# Local style route

The example extension `examples/assetgrove-local-style` makes images with a graph the developer owns, run through core's approved command runner. It trains nothing and calls no paid provider.

## Setup

1. Pack and install it in the game: `npm pack ./examples/assetgrove-local-style`, then `npm install /path/to/the.tgz`.
2. List `@clockgrove/assetgrove-local-style` in the developer settings' `extensions`, and give it a block in `extensionSettings`:

   ```json
   {
     "executable": "/absolute/path/to/node",
     "graph": "/absolute/path/to/approved-graph.cjs",
     "model": "my-local-model-version",
     "endpoint": "http://127.0.0.1:8188",
     "source": "a note on what the model was trained on"
   }
   ```

   `executable` and `graph` are absolute paths. `endpoint` is http on `localhost`, `127.0.0.1` or `[::1]`. `source` is optional free text; absent, it is recorded as `unknown`.

3. Add a provider with `"adapter": "local-style:image"`, `"free": true` and `baseURL` equal to `endpoint`.
4. Route `image` to that provider with the exact `model`.

## A call

The executable runs with the graph path, endpoint and model as arguments; for Node, the graph is the script. It runs in scratch with `input/request.json`. That file holds the image request, the references as media type and base64, and an `identity` (model, graph path, graph SHA-256, endpoint, `source`). It must write `output/image.png`.

The call's request ID is a JSON object: the same identity, the command hash and the output's SHA-256.

The graph is hashed into the command, so a changed graph needs a fresh approval. Approve it by hash in `commands.approved`, or by a person (`assetgrove confirm`). Approved graph code is trusted, not sandboxed, and can reach the whole computer. A graph must use the endpoint it is given.

## Doctor and source

The package's named export `doctor(settings)` returns `mediaEndpoint`, `model`, `graph` and `source`. A local endpoint says where data goes, not what the model was trained on.

## Editing the extension

The source is `src/index.ts` and the shipped runtime is `index.js`. After editing the source, regenerate `index.js` with `stripTypeScriptTypes` from `node:module`, then format it.
