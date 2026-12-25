Optional On-Device Visual Safety Model Directory
=================================================
Drop a quantized MobileNetV2 5-class NSFW TensorFlow Lite model named:

  nsfw_mobilenet.tflite

into this directory (`android/monitoring/src/main/assets/models/nsfw_mobilenet.tflite`)
and rebuild the APK to enable instant (~40ms) zero-upload on-device visual NSFW pre-screening
compatible with GantMan/nsfw_model (MIT License, input [1, 224, 224, 3], output
[drawings, hentai, neutral, porn, sexy]).

When this file is absent, FamilyGuard automatically falls back to Option 2 (periodic
user-authorized backend VLM screening via local ONNX CLIP / Gemini Flash / Ollama with
automatic immediate deletion of safe frames).
