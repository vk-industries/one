// Single source of truth for every tool: used by the UI, the command palette,
// per-page SEO (title / description / JSON-LD) and the build-time prerender + sitemap.
// Keep this file plain ESM (no JSX, no import.meta.env) so Node can import it.

export const CATEGORIES = [
  { id: 'image', label: 'Image & Design', icon: 'bi-image', blurb: 'Remove backgrounds, vectorize, pick colors and design with glass.' },
  { id: 'video', label: 'Video & Audio', icon: 'bi-camera-video', blurb: 'Trim, compress, edit and clean up video and audio.' },
  { id: 'documents', label: 'Documents & Files', icon: 'bi-file-earmark-text', blurb: 'Convert, merge and unpack documents and archives.' },
  { id: 'utilities', label: 'Utilities', icon: 'bi-lightning-charge', blurb: 'QR codes, calculators, translation and everyday helpers.' },
  { id: 'ai', label: 'AI Assistants', icon: 'bi-stars', blurb: 'Multimodal AI that can see, hear and speak.' },
];

// server: 'none'     -> works fully in the browser
//         'partial'  -> some features need the ONE.AI server
//         'required' -> needs the ONE.AI server
// tint: [from, to] gradient for the app-icon tile
export const TOOLS = [
  {
    id: 'image-background-remover',
    slug: 'image-background-remover',
    name: 'Image Background Remover',
    short: 'Background Remover',
    category: 'image',
    icon: 'bi-image-fill',
    tint: ['#0aa83a', '#046a1c'],
    server: 'required',
    popular: true,
    description: 'Remove the background from any photo with AI and download a transparent PNG.',
    long:
      'Upload a JPG, PNG or WebP photo and ONE.AI cuts out the subject automatically, leaving a clean transparent PNG you can drop into designs, product listings, ID photos or social posts. No sign-up and no watermark.',
    how: ['Upload a photo (up to 20 MB).', 'Press “Remove Background” and wait for the AI to finish.', 'Download the transparent PNG or try another image.'],
    faqs: [
      { q: 'Which image formats are supported?', a: 'PNG, JPG/JPEG, WebP and BMP up to 20 MB.' },
      { q: 'Why is the first run slower?', a: 'The AI model has to load the first time it is used. Later images process much faster.' },
    ],
    keywords: ['remove background from image', 'background remover online free', 'transparent background png maker', 'ai background eraser', 'cutout image online', 'remove bg', 'product photo background remover'],
  },
  {
    id: 'video-background-remover',
    slug: 'video-background-remover',
    name: 'Video Background Remover',
    short: 'Video BG Remover',
    category: 'video',
    icon: 'bi-play-circle-fill',
    tint: ['#0f9d9a', '#066663'],
    server: 'required',
    popular: true,
    description: 'Remove or replace the background of any video with AI – no green screen needed.',
    long:
      'Take a normal video and let AI separate the person or object from the background. Export a clean result for presentations, reels, tutorials and product demos without a green screen.',
    how: ['Upload your video.', 'Choose the output style and start processing.', 'Preview the result and download it.'],
    faqs: [
      { q: 'Do I need a green screen?', a: 'No. The AI detects the subject on its own, although clear lighting gives the cleanest edges.' },
      { q: 'How long does it take?', a: 'Longer videos take longer. A progress bar shows the status while the server works.' },
    ],
    keywords: ['remove video background online', 'video background remover free', 'green screen remover', 'transparent video maker', 'ai video background removal'],
  },
  {
    id: 'image-to-svg',
    slug: 'image-to-svg-converter',
    name: 'Image to SVG Converter',
    short: 'Image to SVG',
    category: 'image',
    icon: 'bi-vector-pen',
    tint: ['#7c5cff', '#4a2fd0'],
    server: 'required',
    description: 'Convert PNG or JPG images into scalable SVG vector graphics.',
    long:
      'Turn logos, icons and illustrations into crisp, infinitely scalable SVG files. Ideal for designers, print shops, laser cutting and websites that need sharp graphics at any size.',
    how: ['Upload a PNG or JPG.', 'Start the conversion.', 'Download the SVG file.'],
    faqs: [
      { q: 'What works best?', a: 'High-contrast logos, icons and line art convert best. Detailed photos produce large SVG files.' },
    ],
    keywords: ['png to svg', 'jpg to svg converter', 'image vectorizer online', 'raster to vector', 'convert image to svg free', 'logo vectorizer'],
  },
  {
    id: 'color-picker',
    slug: 'color-picker-palette-extractor',
    name: 'Color Picker & Palette Extractor',
    short: 'Color Picker',
    category: 'image',
    icon: 'bi-palette-fill',
    tint: ['#ff7a45', '#e0381f'],
    server: 'partial',
    description: 'Pick any color from your screen or extract a palette from an image.',
    long:
      'Find the exact HEX, RGB and HSL value of any color. Upload an image to extract its dominant palette, or sample colors directly from the screen with the eyedropper.',
    how: ['Upload an image or start the screen eyedropper.', 'Click any pixel to read its color codes.', 'Copy the HEX, RGB or HSL value.'],
    faqs: [
      { q: 'Can I pick colors from other windows?', a: 'On browsers that support the EyeDropper API (Chrome, Edge) you can sample anywhere on screen.' },
    ],
    keywords: ['color picker from image', 'extract color palette from image', 'hex color finder', 'eyedropper tool online', 'screen color picker', 'image color palette generator'],
  },
  {
    id: 'glass-studio',
    slug: 'glassmorphism-css-generator',
    name: 'Glassmorphism CSS Generator',
    short: 'Glass Studio',
    category: 'image',
    icon: 'bi-layers-half',
    tint: ['#38bdf8', '#2563eb'],
    server: 'none',
    popular: true,
    description: 'Tune a frosted-glass material visually and copy production-ready CSS.',
    long:
      'Adjust blur, transparency, saturation, border and shadow on a live preview, then copy the CSS for a modern frosted-glass (glassmorphism) card or navbar.',
    how: ['Move the sliders until the glass looks right.', 'Preview it on different backgrounds.', 'Copy the generated CSS into your project.'],
    faqs: [
      { q: 'Does it work in all browsers?', a: 'It uses backdrop-filter, supported by all current browsers. Add a solid fallback color for older ones.' },
    ],
    keywords: ['glassmorphism generator', 'css glass effect', 'frosted glass css', 'backdrop-filter generator', 'glass card css'],
  },
  {
    id: 'creative-studio',
    slug: 'video-editor-collage-maker',
    name: 'Video Editor & Collage Maker',
    short: 'Creative Studio',
    category: 'video',
    icon: 'bi-magic',
    tint: ['#ec4899', '#a21caf'],
    server: 'required',
    description: 'Add filters, text and music to video, build photo collages and fade audio.',
    long:
      'A lightweight creative workspace: apply filters, change aspect ratios for Reels/Shorts/TikTok, overlay text, add background music, build collages and create audio fades.',
    how: ['Pick video, collage or audio mode.', 'Upload your files and choose effects.', 'Render and download the finished file.'],
    faqs: [
      { q: 'Can I change a video to 9:16?', a: 'Yes. Choose a vertical ratio to prepare clips for Reels, Shorts and TikTok.' },
    ],
    keywords: ['online video editor', 'photo collage maker', 'add music to video', 'video filters online', 'change video aspect ratio', 'audio fade in out'],
  },
  {
    id: 'media-optimizer',
    slug: 'compress-video-image-audio',
    name: 'Compress Video, Image & Audio',
    short: 'Media Optimizer',
    category: 'video',
    icon: 'bi-sliders',
    tint: ['#f59e0b', '#c2410c'],
    server: 'required',
    popular: true,
    description: 'Shrink the file size of videos, images and audio without wrecking quality.',
    long:
      'Compress or re-encode images, videos and audio so they upload faster, fit email limits and save storage. Choose a smaller size or a different format in one step.',
    how: ['Upload an image, video or audio file.', 'Choose the quality or target size.', 'Download the optimized file.'],
    faqs: [
      { q: 'Will quality drop?', a: 'Some compression is lossy. Start with a balanced setting and compare before and after.' },
    ],
    keywords: ['compress video online', 'reduce image size', 'video compressor free', 'compress mp3', 'shrink file size', 'convert video format'],
  },
  {
    id: 'video-audio-trimmer',
    slug: 'video-audio-trimmer',
    name: 'Video & Audio Trimmer',
    short: 'Trimmer',
    category: 'video',
    icon: 'bi-scissors',
    tint: ['#ef4444', '#b91c1c'],
    server: 'required',
    description: 'Cut and trim video or audio with frame-accurate start and end points.',
    long:
      'Select the exact start and end of a clip, preview it and export only the part you need. Works for MP4, MOV, MP3, WAV and more.',
    how: ['Upload a video or audio file.', 'Drag the handles to choose the section.', 'Export and download the trimmed clip.'],
    faqs: [
      { q: 'Can I cut several parts?', a: 'Yes. Create more than one segment and download each result.' },
    ],
    keywords: ['trim video online', 'audio cutter', 'video cutter free', 'cut mp3 online', 'clip video online'],
  },
  {
    id: 'video-link-download',
    slug: 'video-downloader',
    name: 'Video Downloader from Link',
    short: 'Video Downloader',
    category: 'video',
    icon: 'bi-cloud-arrow-down-fill',
    tint: ['#2563eb', '#1e3a8a'],
    server: 'required',
    adSafe: false,
    description: 'Save videos you own or have permission to use from a direct link.',
    long:
      'Paste a link to a video you have the right to download and save it for offline use. Always respect the copyright and the terms of the website the video comes from.',
    how: ['Paste the video link.', 'Choose a format and quality.', 'Download the file.'],
    faqs: [
      { q: 'Is it legal to download any video?', a: 'No. Only download content you own or have permission to save, and follow the source site’s terms.' },
    ],
    keywords: ['video downloader', 'download video from link', 'save video offline'],
  },
  {
    id: 'file-merger',
    slug: 'merge-video-audio-pdf-word',
    name: 'Merge Video, Audio, PDF & Word',
    short: 'File Merger',
    category: 'documents',
    icon: 'bi-intersect',
    tint: ['#14b8a6', '#0f766e'],
    server: 'required',
    popular: true,
    description: 'Combine videos, audio files, PDFs or Word documents into a single file.',
    long:
      'Join several files of the same kind into one: merge PDFs, combine video clips, stitch audio tracks or merge Word documents, in the order you choose.',
    how: ['Select two or more files.', 'Arrange them in the order you want.', 'Merge and download the combined file.'],
    faqs: [
      { q: 'Can I mix different file types?', a: 'Merge files of the same type for best results, for example PDFs with PDFs.' },
    ],
    keywords: ['merge pdf online', 'combine videos', 'join audio files', 'merge word documents', 'pdf merger free'],
  },
  {
    id: 'document-formatter',
    slug: 'document-converter',
    name: 'Document Converter',
    short: 'Doc Converter',
    category: 'documents',
    icon: 'bi-file-earmark-pdf-fill',
    tint: ['#dc2626', '#7f1d1d'],
    server: 'required',
    popular: true,
    description: 'Convert documents between PDF, Word, text and more – with built-in preview and OCR.',
    long:
      'Convert PDF to Word, Word to PDF and many other formats, preview the result in the browser, run OCR on scanned pages and merge documents.',
    how: ['Upload one or more documents.', 'Choose the output format.', 'Preview and download the converted files.'],
    faqs: [
      { q: 'Can it read scanned PDFs?', a: 'Yes, the OCR option extracts text from scanned pages and images.' },
    ],
    keywords: ['pdf to word converter', 'word to pdf', 'document converter online', 'convert docx', 'file format converter', 'ocr pdf online'],
  },
  {
    id: 'zip-converter',
    slug: 'zip-tar-archive-tool',
    name: 'ZIP & TAR Archive Tool',
    short: 'Zip Tool',
    category: 'documents',
    icon: 'bi-file-earmark-zip-fill',
    tint: ['#8b5cf6', '#5b21b6'],
    server: 'required',
    description: 'Create, open, browse, preview and extract ZIP and TAR archives online.',
    long:
      'Make a ZIP from your files, or open an existing ZIP/TAR to browse its contents, preview files and extract only what you need.',
    how: ['Choose “Create” or “Open”.', 'Add files or pick an archive.', 'Download the archive or extract files.'],
    faqs: [
      { q: 'Can I preview files without extracting?', a: 'Yes. Images, video, audio, PDFs and text can be previewed inside the archive.' },
    ],
    keywords: ['create zip online', 'extract zip file', 'open tar file', 'zip converter', 'unzip online free'],
  },
  {
    id: 'link-to-qr',
    slug: 'qr-code-generator',
    name: 'QR Code Generator',
    short: 'QR Generator',
    category: 'utilities',
    icon: 'bi-qr-code',
    tint: ['#111827', '#374151'],
    server: 'partial',
    popular: true,
    description: 'Make QR codes for links, Wi-Fi, contacts and more – with tracking and AR video.',
    long:
      'Generate a clean QR code for a website, Wi-Fi network, contact card or text. Customize it, download it as an image and track scans for supported types.',
    how: ['Choose what the QR code should contain.', 'Customize colors and style.', 'Download the QR code.'],
    faqs: [
      { q: 'Do QR codes expire?', a: 'Static QR codes never expire. Tracked codes depend on the ONE.AI server staying online.' },
    ],
    keywords: ['qr code generator free', 'wifi qr code', 'vcard qr code', 'link to qr code', 'qr code with tracking', 'custom qr code maker'],
  },
  {
    id: 'translator',
    slug: 'ai-text-translator',
    name: 'AI Text Translator',
    short: 'Translator',
    category: 'utilities',
    icon: 'bi-translate',
    tint: ['#0ea5e9', '#0369a1'],
    server: 'required',
    popular: true,
    description: 'Translate text between dozens of languages instantly.',
    long:
      'Paste text, pick the source and target language and get an instant translation. Useful for messages, documents, study material and customer support.',
    how: ['Paste or type your text.', 'Choose the languages.', 'Copy the translation.'],
    faqs: [
      { q: 'How many languages are supported?', a: 'Dozens of major world languages, including Hindi, Malayalam, Tamil, Arabic, Spanish and French.' },
    ],
    keywords: ['translate text online', 'ai translator free', 'online translator', 'english to hindi translator', 'english to malayalam translation', 'multi language translator'],
  },
  {
    id: 'scientific-calculator',
    slug: 'scientific-calculator-online',
    name: 'Scientific Calculator',
    short: 'Calculator',
    category: 'utilities',
    icon: 'bi-calculator',
    tint: ['#64748b', '#334155'],
    server: 'none',
    popular: true,
    description: 'Scientific math, equation solving, finance, health and unit conversion in one place.',
    long:
      'A full scientific calculator with equation solving, derivatives and simplification, plus finance (EMI, interest), health (BMI) and unit conversion tools.',
    how: ['Type or tap an expression.', 'Switch between math, finance, health and units.', 'Copy the result.'],
    faqs: [
      { q: 'Does it need internet?', a: 'No. The calculator runs entirely in your browser, even offline once the app is installed.' },
    ],
    keywords: ['scientific calculator online', 'equation solver', 'emi calculator', 'bmi calculator', 'unit converter online', 'derivative calculator'],
  },
  {
    id: 'minicpm-studio',
    slug: 'ai-vision-voice-assistant',
    name: 'AI Vision & Voice Assistant',
    short: 'AI Assistant',
    category: 'ai',
    icon: 'bi-eye-fill',
    tint: ['#a855f7', '#6d28d9'],
    server: 'required',
    description: 'Multimodal AI that can look at images, listen to audio and answer back.',
    long:
      'Ask questions about an image, describe what is in a photo or talk to the assistant. Built on a multimodal model that can see, hear and speak.',
    how: ['Upload an image or record audio.', 'Ask your question.', 'Read or listen to the answer.'],
    faqs: [
      { q: 'What can I ask about an image?', a: 'Describe it, read text from it, identify objects or ask follow-up questions.' },
    ],
    keywords: ['multimodal ai', 'ai image analysis', 'describe image ai', 'ai voice assistant', 'free ai assistant online'],
  },
];

export const getTool = (slugOrId) => TOOLS.find((t) => t.slug === slugOrId || t.id === slugOrId);
export const getCategory = (id) => CATEGORIES.find((c) => c.id === id);
export const toolsByCategory = (id) => TOOLS.filter((t) => t.category === id);
export const popularTools = () => TOOLS.filter((t) => t.popular);
export const toolPath = (t) => `/tools/${t.slug}`;

export function relatedTools(tool, n = 4) {
  const same = TOOLS.filter((t) => t.id !== tool.id && t.category === tool.category);
  const rest = TOOLS.filter((t) => t.id !== tool.id && t.category !== tool.category);
  return [...same, ...rest].slice(0, n);
}

// Light relevance scoring used by the command palette and the tools search.
export function searchTools(query, list = TOOLS) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/);
  return list
    .map((t) => {
      const hay = {
        name: `${t.name} ${t.short}`.toLowerCase(),
        kw: t.keywords.join(' ').toLowerCase(),
        desc: `${t.description} ${t.long}`.toLowerCase(),
        cat: t.category,
      };
      let score = 0;
      for (const w of words) {
        if (hay.name.includes(w)) score += 5;
        if (hay.kw.includes(w)) score += 3;
        if (hay.desc.includes(w)) score += 1;
        if (hay.cat.includes(w)) score += 1;
      }
      return { t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.t);
}
