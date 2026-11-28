export const formatBytes = (n) => {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};
export const formatDuration = (s) => {
  if (!Number.isFinite(s)) return '0:00';
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
};
export const baseName = (name = 'file') => name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'file';
export const extOf = (name = '') => (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
export const kindOf = (file) => {
  const t = file?.type || '';
  const e = extOf(file?.name);
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/') || ['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(e)) return 'video';
  if (t.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'].includes(e)) return 'audio';
  if (e === 'pdf' || t === 'application/pdf') return 'pdf';
  if (['doc', 'docx'].includes(e)) return 'doc';
  return 'file';
};
export const KIND_ICON = { image: 'bi-file-earmark-image', video: 'bi-file-earmark-play', audio: 'bi-file-earmark-music', pdf: 'bi-file-earmark-pdf', doc: 'bi-file-earmark-word', file: 'bi-file-earmark' };
