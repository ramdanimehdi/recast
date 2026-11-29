/** Built-in virtual backgrounds for the coach's camera, one per field (drawn, so no image files). */
export interface BackgroundPreset {
  id: string
  name: string
  /** CSS preview for pickers */
  css: string
}

export const CAMERA_PRESETS: BackgroundPreset[] = [
  { id: 'studio', name: 'استوديو', css: 'radial-gradient(circle at 50% 35%, #2c5f5a, #12212a 70%)' },
  { id: 'training', name: 'تدريب', css: 'linear-gradient(180deg, #efe6d8 0 62%, #c9b79c 62%)' },
  { id: 'hr', name: 'موارد بشرية', css: 'linear-gradient(160deg, #e3efe6, #a9cdb5)' },
  { id: 'marketing', name: 'تسويق', css: 'linear-gradient(135deg, #ff7a3d, #e84a8a)' },
  { id: 'leadership', name: 'قيادة', css: 'linear-gradient(180deg, #1b2236, #0c1020)' },
  { id: 'sales', name: 'مبيعات', css: 'linear-gradient(160deg, #127a6e, #0b3f3a)' },
  { id: 'tech', name: 'تقنية', css: 'linear-gradient(160deg, #0d1b3d, #102a5c)' },
  { id: 'office', name: 'مكتب', css: 'linear-gradient(90deg, #dfe3e8 0 60%, #f6f2ea 60%)' }
]
