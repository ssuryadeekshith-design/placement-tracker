export async function workdayPhoto(file) {
  if (!file || file.size > 10 * 1024 * 1024) throw new Error('Choose a profile photo under 10 MB.');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const side = Math.min(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 128, 128);
    return canvas.toDataURL('image/jpeg', 0.60);
  } finally { bitmap.close(); }
}
