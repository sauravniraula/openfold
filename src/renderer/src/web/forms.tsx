import { Check, Copy } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { AuthFailure } from './session'

/** Forms of the pages and dialogs on the web: a label above each field, errors where they belong, one button that shows it is busy. */

interface Problem { text: string; field?: string }
const problemOf = (e: unknown): Problem => ({ text: e instanceof Error ? e.message : String(e), field: e instanceof AuthFailure ? e.field : undefined })

/** One thing at a time, and why the last one failed. */
export function useAction() {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<Problem | null>(null)
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setProblem(null)
    try { await action(); return true } catch (e) { setProblem(problemOf(e)); return false } finally { setBusy(false) }
  }
  return { busy, problem, setProblem, run }
}

/** Loads something when it is first shown, and again on demand. What was there stays until the new answer is in. */
export function useLoad<T>(load: () => Promise<T>): { data: T | null; problem: unknown; again: () => Promise<void> } {
  const [state, setState] = useState<{ data: T | null; problem: unknown }>({ data: null, problem: null })
  const turn = useRef(0)
  const again = async () => {
    const mine = ++turn.current
    try { const data = await load(); if (mine === turn.current) setState({ data, problem: null }) } catch (problem) { if (mine === turn.current) setState((s) => ({ ...s, problem })) }
  }
  useEffect(() => { void again(); return () => { turn.current++ } }, [])
  return { ...state, again }
}

const Trouble = createContext<Problem | null>(null)

const missing = (el: HTMLInputElement) => (el.type === 'email' ? 'Enter an email address.' : el.type === 'password' ? 'Enter a password.' : 'This can’t be empty.')
/** The first field that can't be sent as it is. */
function check(form: HTMLFormElement): (Problem & { field: string }) | null {
  for (const el of form.querySelectorAll('input')) {
    if (el.validity.valid && (!el.required || el.value.trim())) continue
    const v = el.validity
    return { field: el.name, text: v.typeMismatch ? 'This is not a complete email address.' : v.tooShort || el.value.trim() ? `Use at least ${el.minLength} characters.` : missing(el) }
  }
  return null
}

export function Form({ button, busy: words = 'One moment…', submit, className = 'form', kind = 'primary', back, children }: {
  button: string; busy?: string; submit: (values: Record<string, string>, form: HTMLFormElement) => Promise<unknown>; className?: string; kind?: 'primary' | 'button' | 'danger'; /** The way out, left of the button. */ back?: { label: string; run: () => void }; children?: ReactNode
}) {
  const { busy, problem, setProblem, run } = useAction()
  const form = useRef<HTMLFormElement>(null)
  // Whoever hears or sees the error can correct it right away.
  useEffect(() => { if (problem?.field) form.current?.querySelector<HTMLElement>(`[name="${problem.field}"]`)?.focus() }, [problem])
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const el = e.currentTarget, wrong = check(el)
    if (busy) return
    if (wrong) return setProblem(wrong)
    const values = Object.fromEntries([...new FormData(el)].map(([k, v]) => [k, k.toLowerCase().includes('password') ? String(v) : String(v).trim()]))
    void run(() => submit(values, el))
  }
  const placed = problem?.field && form.current?.querySelector(`[name="${problem.field}"]`)
  return (
    <Trouble.Provider value={problem}>
      <form ref={form} className={className} noValidate aria-busy={busy} onSubmit={onSubmit}>
        {children}
        {problem && !placed && <p className="form-error" role="alert">{problem.text}</p>}
        {/* Not disabled while busy, or it would lose the focus. A second press does nothing. */}
        {back
          ? <div className="form-foot"><button type="button" className="button" onClick={back.run}>{back.label}</button><button type="submit" className={kind} aria-disabled={busy}>{busy ? words : button}</button></div>
          : <button type="submit" className={kind} aria-disabled={busy}>{busy ? words : button}</button>}
      </form>
    </Trouble.Provider>
  )
}

export function Field({ label, name, hint, action, first, ...input }: { label: string; name: string; hint?: string; action?: ReactNode; first?: boolean } & Omit<ComponentProps<'input'>, 'name'>) {
  const id = useId(), problem = useContext(Trouble), error = problem?.field === name ? problem.text : null
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input {...input} id={id} name={name} required data-first={first || undefined} aria-invalid={!!error} aria-describedby={error || hint ? `${id}-hint` : undefined} />
      {error ? <small id={`${id}-hint`} role="alert">{error}</small> : hint && <small id={`${id}-hint`}>{hint}</small>}
      {/* Shown beside the label, but after the field for the keyboard, which goes from field to field. */}
      {action}
    </div>
  )
}

/** Google's own mark in Google's own colours, which their rules ask for. The button around it stays ours. */
export function GoogleButton({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="button google" aria-disabled={disabled} onClick={() => { if (!disabled) onClick() }}>
      <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </svg>
      {children}
    </button>
  )
}

/** Copies an address or other text. `label` names it for screen readers where several are in a list. */
export function CopyButton({ text, label, words: first = 'Copy link', quiet, primary }: { text: string; label?: string; words?: string; quiet?: boolean; /** The one thing to do next. */ primary?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2500)
    return () => clearTimeout(timer)
  }, [state])
  const words = { idle: first, copied: 'Copied', failed: 'Could not copy' }[state]
  return (
    <button type="button" className={quiet ? 'quiet plain' : primary ? 'primary' : 'button'} aria-label={state === 'idle' ? label : undefined} onClick={() => void navigator.clipboard.writeText(text).then(() => setState('copied'), () => setState('failed'))}>
      {!quiet && (state === 'copied' ? <Check size={14} /> : <Copy size={14} />)}<span aria-live="polite">{words}</span>
    </button>
  )
}
