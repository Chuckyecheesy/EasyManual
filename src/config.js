export const CONFIG = {
  BACKBOARD_API_KEY: process.env.EXPO_PUBLIC_BACKBOARD_API_KEY,
  /** Official Backboard REST base — messages live at `${BACKBOARD_API_BASE}/threads/messages`. */
  BACKBOARD_API_BASE: process.env.EXPO_PUBLIC_BACKBOARD_API_BASE || 'https://app.backboard.io/api',
  BACKBOARD_PROXY_URL: process.env.EXPO_PUBLIC_BACKBOARD_PROXY_URL || 'http://localhost:8788/api',
  /** Vision + manual image → story/solver (exact `model_name` from Backboard). */
  BACKBOARD_STORY_VISION_MODEL_GOOGLE:
    process.env.EXPO_PUBLIC_BACKBOARD_STORY_VISION_MODEL_GOOGLE || 'gemini-2.0-flash',
  BACKBOARD_STORY_VISION_MODEL_OPENAI:
    process.env.EXPO_PUBLIC_BACKBOARD_STORY_VISION_MODEL_OPENAI || 'gpt-4o',
  /** Comic panel images on Backboard (e.g. openai / gpt-image-1). */
  BACKBOARD_IMAGE_PROVIDER: process.env.EXPO_PUBLIC_BACKBOARD_IMAGE_PROVIDER || 'openai',
  BACKBOARD_IMAGE_MODEL: process.env.EXPO_PUBLIC_BACKBOARD_IMAGE_MODEL || 'gpt-image-1',
  /** Plain-language explanations: Bedrock-hosted text model via Backboard (e.g. Claude on Bedrock). */
  BACKBOARD_BEDROCK_TEXT_MODEL:
    process.env.EXPO_PUBLIC_BACKBOARD_BEDROCK_TEXT_MODEL || 'anthropic.claude-3-5-haiku-20241022-v1:0',
  /** When Bedrock refine fails or returns empty, try this model via Backboard `google` (e.g. Gemini 2.5 Flash Lite). */
  BACKBOARD_GEMINI_COMIC_REFINE_MODEL:
    process.env.EXPO_PUBLIC_BACKBOARD_GEMINI_COMIC_REFINE_MODEL || 'gemini-2.5-flash-lite',
  GEMINI_API_KEY: process.env.EXPO_PUBLIC_GEMINI_API_KEY,
  AWS_ACCESS_KEY_ID: process.env.EXPO_PUBLIC_AWS_ACCESS_KEY_ID,
  AWS_SECRET_ACCESS_KEY: process.env.EXPO_PUBLIC_AWS_SECRET_ACCESS_KEY,
  AWS_REGION: process.env.EXPO_PUBLIC_AWS_REGION || 'us-east-1',
};
