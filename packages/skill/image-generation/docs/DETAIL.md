Ask the agent to draw in any conversation: it loads the image generation skill and calls GPT or Gemini image models through your SoleAPI account, using the official OpenAI Images and Gemini `generateContent` request formats.

- **Models:** every image model in the public SoleAPI catalog. `gpt-image-2.6-sunburst` is the default until you choose another in the header of My gallery; the choice applies to the next image. The agent switches models on its own only when the chosen one is not available; after any other failure it tells you what went wrong and keeps the model.
- **Options:** aspect ratio, 1K/2K/4K resolution, up to four images per request, and up to five reference images for editing.
- **My gallery:** generated images are saved on this computer under the DSH home directory and laid out at their own proportions in My gallery in the sidebar, where you can preview, download, copy the prompt, open the conversation, or delete them.
- **Account:** generation requires signing in to SoleAPI; it is billed to that account at the model's catalog price.
