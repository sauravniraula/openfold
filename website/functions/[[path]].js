// The app, its API and live editing are a Worker of their own (cloud/), which has no other address than this one.
// public/_routes.json says which addresses come here. All others are files of the website and cost no request.
export const onRequest = ({ request, env }) => env.APP.fetch(request)
