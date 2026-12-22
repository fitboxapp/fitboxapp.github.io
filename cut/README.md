# Background cut-out

Runs on the device; photos are not sent anywhere for this.

- `model.onnx`: the small ISNet model from [@imgly/background-removal-data](https://github.com/imgly/background-removal-js) 1.4.5 (AGPL-3.0, see `LICENSE.md`), with its unused extra outputs removed.
- `small.json`: byte changes that turn the model from 1024 to 768 pixels, for devices without enough memory.
- `ort*`: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.21.0 (MIT).
- `worker.js`: loads the model, runs it and tidies the result.
- `frame.html`: the hidden page the worker runs in. `sw.js` isolates it, so Chrome can use up to four processor cores.
