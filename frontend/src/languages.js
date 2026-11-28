// Supported response languages.
// Add a new entry here to make it available in the UI - nothing else is required.
// `locale` is the BCP-47 tag used for the Gemini system instruction and for
// picking a browser text-to-speech voice.
export const LANGUAGES = [
  { code: 'en', label: 'English', locale: 'en-US' },
  { code: 'te', label: 'Telugu', locale: 'te-IN' },
  { code: 'hi', label: 'Hindi', locale: 'hi-IN' },
  { code: 'ta', label: 'Tamil', locale: 'ta-IN' },
  { code: 'kn', label: 'Kannada', locale: 'kn-IN' },
  { code: 'ml', label: 'Malayalam', locale: 'ml-IN' },
  { code: 'bn', label: 'Bengali', locale: 'bn-IN' },
  { code: 'mr', label: 'Marathi', locale: 'mr-IN' },
  { code: 'gu', label: 'Gujarati', locale: 'gu-IN' },
  { code: 'pa', label: 'Punjabi', locale: 'pa-IN' },
  { code: 'or', label: 'Odia', locale: 'or-IN' },
  { code: 'as', label: 'Assamese', locale: 'as-IN' },
  { code: 'ur', label: 'Urdu', locale: 'ur-PK' },
]

export const DEFAULT_LANGUAGE = LANGUAGES[0]

export function findLanguage(code) {
  return LANGUAGES.find((item) => item.code === code) || DEFAULT_LANGUAGE
}