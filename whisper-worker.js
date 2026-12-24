// Model code and weights are fetched only on an explicit analysis request.
const runtime = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
let pipeline, recognizer, model, backend;
const send = (type, fields = {}) => postMessage({type, ...fields});

async function load(device) {
  backend = device;
  send('backend', {device});
  recognizer = await pipeline('automatic-speech-recognition', 'Xenova/whisper-' + model + '.en', {
    device, dtype: device === 'webgpu' ? 'fp16' : 'q8',
    progress_callback(event) {
      const {status, file, loaded, total} = event;
      if (file?.endsWith('.onnx')) send('download', {status, file, loaded, total});
    }
  });
}

async function init(options) {
  model = options.model;
  const lib = await import(runtime);
  pipeline = lib.pipeline;
  lib.env.allowLocalModels = false;
  lib.env.useBrowserCache = true;
  lib.env.backends.onnx.wasm.numThreads = 1;
  if (!options.cpu && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter?.features.has('shader-f16')) {
        await load('webgpu');
        return;
      }
    } catch {
      send('fallback');
    }
  }
  await load('wasm');
}

async function recognize(samples) {
  const result = await recognizer(samples, {
    return_timestamps: 'word', do_sample: false, max_new_tokens: 220
  });
  return result.chunks;
}

self.onmessage = async ({data}) => {
  try {
    if (data.type === 'init') {
      await init(data);
      send('ready');
    } else {
      let words;
      try {
        words = await recognize(data.samples);
      } catch (error) {
        if (backend !== 'webgpu') throw error;
        send('fallback');
        await recognizer.dispose();
        await load('wasm');
        words = await recognize(data.samples);
      }
      send('result', {words});
    }
  } catch (error) {
    send('failure', {message: String(error.message || error).slice(0, 300)});
  }
};

