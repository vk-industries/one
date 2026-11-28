// Lazy loaders so each tool (and its heavy libraries such as pdf.js or mathjs)
// is downloaded only when somebody opens it.
export const TOOL_LOADERS = {
  'image-background-remover': () => import('../Model/ImageBgRemover'),
  'video-background-remover': () => import('../Model/VideoBgRemover'),
  'image-to-svg': () => import('../Model/ImageSvgConverter'),
  'color-picker': () => import('../Model/ColorPicker'),
  'glass-studio': () => import('../Model/Glassmorphism'),
  'creative-studio': () => import('../Model/CreativeStudio'),
  'media-optimizer': () => import('../Model/MediaOptimizer'),
  'video-audio-trimmer': () => import('../Model/VideoAudioTrimmer'),
  'video-link-download': () => import('../Model/VideoLinkDownload'),
  'file-merger': () => import('../Model/Merger'),
  'document-formatter': () => import('../Model/DocumentFormatter'),
  'zip-converter': () => import('../Model/ZipConverter'),
  'link-to-qr': () => import('../Model/LinkToQr'),
  'translator': () => import('../Model/Translator'),
  'scientific-calculator': () => import('../Model/ScientificCalculator'),
  'minicpm-studio': () => import('../Model/MiniCpmStudio'),
};
