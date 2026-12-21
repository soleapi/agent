---
name: image-generation
description: Generate or edit images with GPT and Gemini image models through SoleAPI, and keep them in the local gallery. Load first to enable generate_image and list_image_models whenever the user asks to draw, generate, design, illustrate, or edit a picture.
---

# Image generation

`generate_image` and `list_image_models` become available on the next step; if one is missing later, load `image-generation` again.

- Write the prompt in full: subject, setting, style, lighting, composition, and the exact wording of any text in the image. Translate the user's request into a detailed prompt instead of passing a short phrase through.
- Omit `model` to use the default model. Call `list_image_models` and choose another model only when the user names a model or family (for example "use Gemini" or "use GPT"), or when a call reports that the model is not an available image model.
- Any other failure, such as a refused or failed request, a timeout, or a response without an image, is not fixed by another model. Do not retry with a different model: tell the user what failed, quoting the error, and switch models only if they ask.
- `aspect_ratio` follows the intended use: 16:9 for banners and slides, 9:16 for phone screens and posters, 1:1 when unspecified. GPT models accept 1:1, 3:2, 2:3, 16:9, and 9:16 only.
- Request `count` above 1 only when the user asks for options or variations; every image is billed.
- To edit or continue from an earlier image, pass its gallery id (`img_...`) in `reference_images`. A user's image file can be passed by its path.
- Every generated image is kept in the gallery, but the conversation does not display it on its own. After each successful call, show every returned image in your reply with Markdown, `![short description](</absolute/path/from/the/result.png>)`, using the path the result names. Do not describe the result at length.
- If a call reports that sign-in is required, ask the user to sign in to SoleAPI; do not retry until they have.
