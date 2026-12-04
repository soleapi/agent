---
name: image-generation
description: Generate or edit images with GPT and Gemini image models through SoleAPI, and keep them in the local gallery. Load first to enable generate_image and list_image_models whenever the user asks to draw, generate, design, illustrate, or edit a picture.
---

# Image generation

`generate_image` and `list_image_models` become available on the next step; if one is missing later, load `image-generation` again.

- Write the prompt in full: subject, setting, style, lighting, composition, and the exact wording of any text in the image. Translate the user's request into a detailed prompt instead of passing a short phrase through.
- Omit `model` to use the default model. Call `list_image_models` only when the user names a model or family (for example "use Gemini" or "use GPT"), or when a call reports an unknown model.
- `aspect_ratio` follows the intended use: 16:9 for banners and slides, 9:16 for phone screens and posters, 1:1 when unspecified. GPT models accept 1:1, 3:2, 2:3, 16:9, and 9:16 only.
- Request `count` above 1 only when the user asks for options or variations; every image is billed.
- To edit or continue from an earlier image, pass its gallery id (`img_...`) in `reference_images`. A user's image file can be passed by its path.
- The images are shown to the user in the conversation and kept in the gallery; do not describe the result at length or repeat the file paths unless asked.
- If a call reports that sign-in is required, ask the user to sign in to SoleAPI; do not retry until they have.
