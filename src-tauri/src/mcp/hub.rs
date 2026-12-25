//! Forwards tool calls to the page and matches its replies. Knows nothing about HTTP or Tauri.

use super::APP;
use rmcp::model::*;
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;
use tokio::sync::{oneshot, watch};
use tokio::time::timeout;

/// A tool as the page describes it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    name: String,
    description: String,
    input_schema: JsonObject,
    #[serde(default)]
    read_only: bool,
}

#[derive(Serialize, Clone)]
pub struct Call {
    pub id: u64,
    pub name: String,
    pub args: JsonObject,
}

/// What a connected app reads before anything else. Some cut it after 2000 characters.
const INSTRUCTIONS: &str = include_str!("instructions.md");
/// The page's tool with the design guide. The prompt and the skill pass on what it returns, so its text exists once.
const GUIDE: &str = "get_design_guide";
const PROMPT: &str = "design_board";
/// The guide as a skill inside the server (SEP-2640), for apps that load skills from one.
const SKILL: &str = "skill://design-board/SKILL.md";
const SKILL_NAME: &str = "design-board";
const ABOUT: &str = "Use when designing screens, flows or diagrams on a board. Pages, frames, folders, variables, auto layout and components.";

type Emit = Box<dyn Fn(Call) -> Result<(), String> + Send + Sync>;

pub struct Hub {
    emit: Emit,
    /// `None` while no page is ready.
    tools: watch::Sender<Option<Vec<Tool>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next: AtomicU64,
    /// How long the page may take to start, and to answer a call.
    limits: (Duration, Duration),
}

/// Forgets a call that was answered, timed out or cancelled, so a late reply is ignored.
struct Forget<'a>(&'a Hub, u64);

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        self.0.pending.lock().unwrap().remove(&self.1);
    }
}

impl Hub {
    pub fn new(emit: Emit) -> Hub {
        Hub::with_limits(emit, Duration::from_secs(10), Duration::from_secs(120))
    }

    pub fn with_limits(emit: Emit, start: Duration, answer: Duration) -> Hub {
        Hub { emit, tools: watch::Sender::new(None), pending: Mutex::default(), next: AtomicU64::new(1), limits: (start, answer) }
    }

    pub fn register(&self, specs: Vec<ToolSpec>) {
        let tool = |s: ToolSpec| Tool::new(s.name, s.description, s.input_schema).with_annotations(ToolAnnotations::new().read_only(s.read_only));
        self.tools.send_replace(Some(specs.into_iter().map(tool).collect()));
    }

    /// The page reloaded or closed, so nobody is left to answer what it was running.
    pub fn page_gone(&self) {
        self.tools.send_replace(None);
        for (_, call) in self.pending.lock().unwrap().drain() {
            let _ = call.send(Err(format!("{APP} reloaded or closed while this was running, so it may be only partly done. Check before trying again.")));
        }
    }

    pub fn reply(&self, id: u64, answer: Result<Value, String>) {
        if let Some(call) = self.pending.lock().unwrap().remove(&id) {
            let _ = call.send(answer);
        }
    }

    /// Whether an agent is waiting for the page right now.
    pub fn busy(&self) -> bool {
        !self.pending.lock().unwrap().is_empty()
    }

    /// Waits for a page that is still loading, so nothing asked right after the start gets lost.
    pub async fn ready(&self) -> Result<(), String> {
        self.tools().await.map(drop)
    }

    /// Waits for a page that is still loading, so a client that connects early sees every tool.
    async fn tools(&self) -> Result<Vec<Tool>, String> {
        let mut tools = self.tools.subscribe();
        let ready = timeout(self.limits.0, tools.wait_for(Option::is_some)).await;
        ready.ok().and_then(Result::ok).and_then(|t| t.clone()).ok_or_else(|| format!("The {APP} window is closed or still starting. Open it and try again."))
    }

    async fn call(&self, name: String, args: JsonObject) -> Result<CallToolResult, ErrorData> {
        let tools = match self.tools().await {
            Ok(tools) => tools,
            Err(e) => return Ok(failed(e)),
        };
        if !tools.iter().any(|t| t.name == name) {
            return Err(ErrorData::invalid_params(format!("Unknown tool: {name}"), None));
        }
        let (id, (tx, rx)) = (self.next.fetch_add(1, Relaxed), oneshot::channel());
        self.pending.lock().unwrap().insert(id, tx);
        let _forget = Forget(self, id);
        // `page_gone` clears the tools before the calls, so a page lost before the insert shows up here.
        if self.tools.borrow().is_none() {
            return Ok(failed(format!("{APP} is reloading. Try again.")));
        }
        if let Err(e) = (self.emit)(Call { id, name, args }) {
            return Ok(failed(e));
        }
        Ok(match timeout(self.limits.1, rx).await {
            Ok(Ok(Ok(value))) => CallToolResult::success(vec![content(value)]),
            Ok(Ok(Err(e))) => failed(e),
            Ok(Err(_)) => failed(format!("{APP} stopped before it answered.")),
            Err(_) => failed(format!("{APP} did not answer within {} seconds. The command may still finish, so check before trying again.", self.limits.1.as_secs())),
        })
    }
}

impl Hub {
    /// The whole design guide, as Markdown.
    async fn guide(&self) -> Result<String, ErrorData> {
        let all = JsonObject::from_iter([("topic".to_owned(), "all".into())]);
        let answer = self.call(GUIDE.into(), all).await?;
        let text = answer.content.first().and_then(|c| c.as_text()).map(|t| t.text.clone()).unwrap_or_default();
        if answer.is_error == Some(true) { Err(ErrorData::internal_error(text, None)) } else { Ok(text) }
    }
}

fn prompt() -> Prompt {
    let request = PromptArgument::new("request").with_title("What to make").with_description("For example: three screens for signing up on a phone.").with_required(false);
    Prompt::new(PROMPT, Some(ABOUT), Some(vec![request])).with_title("Design a board")
}

/// Its text comes from the page, so there are no digests to promise.
fn skill() -> Skill {
    Skill::new(SKILL, SkillFrontmatter::new(SKILL_NAME, ABOUT), SkillResources::Dynamic)
}

/// A failure the agent should read and act on, unlike a protocol error, which clients often hide.
fn failed(text: impl Into<String>) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(text)])
}

fn content(value: Value) -> ContentBlock {
    match value {
        Value::Object(o) if o.len() == 1 && o.get("image").is_some_and(Value::is_string) => ContentBlock::image(o["image"].as_str().unwrap_or_default(), "image/png"),
        Value::String(text) => ContentBlock::text(text),
        Value::Null => ContentBlock::text("Done."),
        other => ContentBlock::text(other.to_string()),
    }
}

fn info() -> ServerConfig {
    ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_prompts().enable_resources().enable_skills().build())
        .with_server_info(Implementation::new(APP.to_lowercase(), env!("CARGO_PKG_VERSION")).with_title(APP))
        .with_instructions(INSTRUCTIONS.trim().replace("{app}", APP))
}

impl ServerHandler for Hub {
    fn get_info(&self) -> ServerConfig {
        info()
    }

    async fn list_tools(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListToolsResult, ErrorData> {
        self.tools().await.map(ListToolsResult::with_all_items).map_err(|e| ErrorData::internal_error(e, None))
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        tokio::select! {
            answer = self.call(request.name.into_owned(), request.arguments.unwrap_or_default()) => answer.map(Into::into),
            _ = context.ct.cancelled() => Err(ErrorData::internal_error("Cancelled", None)),
        }
    }

    async fn list_prompts(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListPromptsResult, ErrorData> {
        Ok(ListPromptsResult::with_all_items(vec![prompt()]))
    }

    async fn get_prompt(&self, request: GetPromptRequestParams, _: RequestContext<RoleServer>) -> Result<GetPromptResponse, ErrorData> {
        if request.name != PROMPT {
            return Err(ErrorData::invalid_params(format!("Unknown prompt: {}", request.name), None));
        }
        let wish = request.arguments.as_ref().and_then(|a| a.get("request")).and_then(Value::as_str).map(str::trim).filter(|w| !w.is_empty());
        let task = wish.map_or_else(|| format!("Follow this guide for what I ask you to make in {APP}."), |w| format!("Follow this guide and make this in {APP}:\n\n{w}"));
        let message = PromptMessage::new_text(Role::User, format!("{}\n\n---\n\n{task}", self.guide().await?));
        Ok(GetPromptResult::new(vec![message]).with_description(ABOUT).into())
    }

    async fn list_skills(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListSkillsResult, ErrorData> {
        Ok(ListSkillsResult::with_all_items(vec![skill()]))
    }

    async fn get_skill(&self, request: GetSkillRequestParams, _: RequestContext<RoleServer>) -> Result<GetSkillResult, ErrorData> {
        if request.uri != SKILL {
            return Err(ErrorData::invalid_params(format!("Unknown skill: {}", request.uri), None));
        }
        Ok(GetSkillResult::new(skill()))
    }

    async fn list_resources(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListResourcesResult, ErrorData> {
        let guide = Resource::new(SKILL, SKILL_NAME).with_title("Design guide for boards").with_description(ABOUT).with_mime_type("text/markdown");
        Ok(ListResourcesResult::with_all_items(vec![guide]))
    }

    async fn read_resource(&self, request: ReadResourceRequestParams, _: RequestContext<RoleServer>) -> Result<ReadResourceResponse, ErrorData> {
        if request.uri != SKILL {
            return Err(ErrorData::resource_not_found(format!("Unknown resource: {}", request.uri), None));
        }
        let text = format!("---\nname: {SKILL_NAME}\ndescription: {ABOUT}\n---\n\n{}", self.guide().await?);
        Ok(ReadResourceResult::new(vec![ResourceContents::text(text, SKILL).with_mime_type("text/markdown")]).into())
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    pub fn specs(value: Value) -> Vec<ToolSpec> {
        serde_json::from_value(value).unwrap()
    }

    /// A hub whose page is `answer`: `None` leaves the call open. Also returns the calls it saw.
    pub fn hub(answer: impl Fn(&Call) -> Option<Result<Value, String>> + Send + Sync + 'static) -> (Arc<Hub>, Arc<Mutex<Vec<Call>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let hub = Arc::new_cyclic(|me: &std::sync::Weak<Hub>| {
            let (me, seen) = (me.clone(), seen.clone());
            let emit = move |call: Call| {
                seen.lock().unwrap().push(call.clone());
                if let (Some(hub), Some(answer)) = (me.upgrade(), answer(&call)) {
                    hub.reply(call.id, answer);
                }
                Ok(())
            };
            Hub::with_limits(Box::new(emit), Duration::from_millis(200), Duration::from_millis(400))
        });
        hub.register(specs(json!([
            { "name": "echo", "description": "Echoes", "inputSchema": { "type": "object" }, "readOnly": true },
            { "name": "hang", "description": "Never answers", "inputSchema": { "type": "object" } }
        ])));
        (hub, seen)
    }

    fn text(result: &CallToolResult) -> String {
        serde_json::to_value(result).unwrap()["content"][0]["text"].as_str().unwrap().to_owned()
    }

    fn args(value: Value) -> JsonObject {
        serde_json::from_value(value).unwrap()
    }

    #[tokio::test]
    async fn turns_replies_into_content() {
        let (hub, _) = hub(|call| Some(call.args.get("error").map_or(Ok(call.args.get("give").cloned().unwrap_or_default()), |e| Err(e.as_str().unwrap().into()))));
        let ask = |a: Value| hub.call("echo".into(), args(a));
        assert_eq!(text(&ask(json!({ "give": { "a": 1 } })).await.unwrap()), r#"{"a":1}"#);
        assert_eq!(text(&ask(json!({ "give": "plain" })).await.unwrap()), "plain");
        assert_eq!(text(&ask(json!({})).await.unwrap()), "Done.");
        let image = serde_json::to_value(ask(json!({ "give": { "image": "aGk=" } })).await.unwrap()).unwrap();
        assert_eq!(image["content"][0], json!({ "type": "image", "data": "aGk=", "mimeType": "image/png" }));
        let error = ask(json!({ "error": "No open board" })).await.unwrap();
        assert_eq!((error.is_error, text(&error).as_str()), (Some(true), "No open board"));
        assert!(hub.call("missing".into(), args(json!({}))).await.unwrap_err().message.contains("missing"));
        assert!(!hub.busy());
    }

    #[tokio::test]
    async fn answers_calls_out_of_order() {
        let (hub, seen) = hub(|_| None);
        let run = |n: u64| { let hub = hub.clone(); tokio::spawn(async move { hub.call("echo".into(), args(json!({ "n": n }))).await.unwrap() }) };
        let calls: Vec<_> = (0..20).map(run).collect();
        while seen.lock().unwrap().len() < 20 {
            tokio::task::yield_now().await;
        }
        let ids: Vec<(u64, Value)> = seen.lock().unwrap().iter().map(|c| (c.id, c.args["n"].clone())).collect();
        ids.into_iter().rev().for_each(|(id, n)| hub.reply(id, Ok(n)));
        for (n, call) in calls.into_iter().enumerate() {
            assert_eq!(text(&call.await.unwrap()), n.to_string());
        }
    }

    #[tokio::test]
    async fn gives_up_on_a_silent_page_and_ignores_strays() {
        let (hub, seen) = hub(|_| None);
        let result = hub.call("hang".into(), args(json!({}))).await.unwrap();
        assert!(result.is_error == Some(true) && text(&result).contains("did not answer"));
        assert!(!hub.busy());
        let id = seen.lock().unwrap()[0].id;
        hub.reply(id, Ok(json!("late")));
        hub.reply(9999, Ok(json!("unknown")));
    }

    #[tokio::test]
    async fn a_reload_fails_running_calls_and_later_ones_wait_for_the_new_page() {
        let (hub, seen) = hub(|_| None);
        let running = { let hub = hub.clone(); tokio::spawn(async move { hub.call("hang".into(), args(json!({}))).await.unwrap() }) };
        while seen.lock().unwrap().is_empty() {
            tokio::task::yield_now().await;
        }
        hub.page_gone();
        assert!(text(&running.await.unwrap()).contains("reloaded"));
        let waiting = { let hub = hub.clone(); tokio::spawn(async move { hub.tools().await }) };
        tokio::time::sleep(Duration::from_millis(50)).await;
        hub.register(specs(json!([{ "name": "new", "description": "", "inputSchema": {} }])));
        assert_eq!(waiting.await.unwrap().unwrap()[0].name, "new");
        hub.page_gone();
        assert!(text(&hub.call("new".into(), args(json!({}))).await.unwrap()).contains("closed or still starting"));
    }

    #[tokio::test]
    async fn reports_a_closed_window() {
        let hub = Hub::with_limits(Box::new(|_| Err("The window is closed.".into())), Duration::ZERO, Duration::from_secs(5));
        hub.register(specs(json!([{ "name": "a", "description": "", "inputSchema": {} }])));
        assert_eq!(text(&hub.call("a".into(), args(json!({}))).await.unwrap()), "The window is closed.");
        assert!(!hub.busy());
    }
}
