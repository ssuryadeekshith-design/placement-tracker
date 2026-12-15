import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import './ProfilePhoto.css';
import api from './api';

const accept = '.jpg,.jpeg,.png,.heic,.heif,.webp,image/jpeg,image/png,image/webp,image/heic,image/heif';
const formatError = 'Choose a JPG, PNG, HEIC, HEIF, or WEBP photo.';
const original = { zoom: 1, x: 0, y: 0, turns: 0 };
const limit = (value, range) => Math.max(-range, Math.min(range, value));

async function decode(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a profile photo no larger than 10 MB.');
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const tag = (start, length) => String.fromCharCode(...bytes.slice(start, start + length));
  const heif = tag(4, 4) === 'ftyp' && !['avif', 'avis'].includes(tag(8, 4)) && (/(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/.test(tag(8, 24)) || /\.(heic|heif)$/i.test(file.name));
  if (!(bytes[0] === 255 && bytes[1] === 216) && !(bytes[0] === 137 && tag(1, 3) === 'PNG') && !(tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') && !heif)
    throw new Error(formatError);
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    if (heif) {
      try {
        const { heicTo } = await import('heic-to/csp');
        const converted = await heicTo({ blob: file, type: 'image/png' });
        return await createImageBitmap(converted);
      } catch { /* use the friendly decode error below */ }
    }
    throw new Error('This photo could not be opened. Choose another photo.');
  }
}

function dimensions(image, crop) {
  const scale = crop.zoom / Math.min(image.width, image.height);
  const sideways = crop.turns % 2 === 1;
  return { scale, x: ((sideways ? image.height : image.width) * scale - 1) / 2, y: ((sideways ? image.width : image.height) * scale - 1) / 2 };
}
function constrain(image, crop) {
  const edges = dimensions(image, crop);
  return { ...crop, x: limit(crop.x, Math.max(0, edges.x)), y: limit(crop.y, Math.max(0, edges.y)) };
}
function draw(canvas, image, crop, clip) {
  const size = canvas.width;
  const context = canvas.getContext('2d');
  const scale = dimensions(image, crop).scale * size;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, size, size);
  context.save();
  if (clip) {
    context.beginPath(); context.arc(size / 2, size / 2, size / 2, 0, 2 * Math.PI); context.clip();
  }
  context.translate(size * (.5 + crop.x), size * (.5 + crop.y));
  context.rotate(crop.turns * Math.PI / 2);
  context.drawImage(image, -image.width * scale / 2, -image.height * scale / 2, image.width * scale, image.height * scale);
  context.restore();
}

function Modal({ children, onCancel, crop = false }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-label={crop ? 'Crop profile photo' : 'Profile picture'} className={`profile-photo-dialog ${crop ? 'profile-photo-editor' : ''}`}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onCancel(); }}>{children}</dialog>;
}

function Crop({ image, cancel, save }) {
  const [crop, setCrop] = useState(original);
  const surface = useRef(null);
  const preview = useRef(null);
  const points = useRef(new Map());
  function change(recipe) { setCrop(current => constrain(image, recipe(current))); }
  const zoomTo = value => change(current => ({ ...current, zoom: Math.max(1, Math.min(5, value)), x: current.x * value / current.zoom, y: current.y * value / current.zoom }));
  useEffect(() => {
    draw(surface.current, image, crop, false);
    draw(preview.current, image, crop, true);
  }, [image, crop]);
  useEffect(() => {
    const canvas = surface.current;
    function wheel(event) {
      event.preventDefault();
      setCrop(current => {
        const zoom = Math.max(1, Math.min(5, current.zoom * Math.exp(-event.deltaY * .003)));
        return constrain(image, { ...current, zoom, x: current.x * zoom / current.zoom, y: current.y * zoom / current.zoom });
      });
    }
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => canvas.removeEventListener('wheel', wheel);
  }, [image]);
  function move(event) {
    const active = points.current;
    const previous = active.get(event.pointerId);
    if (!previous) return;
    const next = [event.clientX, event.clientY];
    const second = [...active].find(([id]) => id !== event.pointerId)?.[1];
    const size = event.currentTarget.getBoundingClientRect().width;
    active.set(event.pointerId, next);
    const distance = point => Math.hypot(point[0] - second[0], point[1] - second[1]);
    const ratio = second && distance(previous) > 0 ? distance(next) / distance(previous) : 1;
    const divisor = second ? 2 * size : size;
    change(current => {
      const zoom = Math.max(1, Math.min(5, current.zoom * ratio));
      return { ...current, zoom, x: current.x * zoom / current.zoom + (next[0] - previous[0]) / divisor,
        y: current.y * zoom / current.zoom + (next[1] - previous[1]) / divisor };
    });
  }
  function finish() {
    const output = document.createElement('canvas');
    output.width = output.height = 512;
    draw(output, image, crop, true);
    let quality = .8;
    let result = output.toDataURL('image/jpeg', quality);
    while (result.length > 260000 && quality > .45) {
      quality -= .1;
      result = output.toDataURL('image/jpeg', quality);
    }
    save(result);
  }
  return <Modal crop onCancel={cancel}>
    <h2>Crop profile photo</h2>
    <div className="profile-photo-stage">
      <canvas ref={surface} width="512" height="512" tabIndex={0} aria-label="Photo position. Use the arrow keys or drag to move."
        onPointerDown={event => {
          if (points.current.size === 2) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          points.current.set(event.pointerId, [event.clientX, event.clientY]);
        }} onPointerMove={move} onLostPointerCapture={event => points.current.delete(event.pointerId)}
        onKeyDown={event => {
          const offset = { ArrowUp: [0, -.04], ArrowDown: [0, .04], ArrowLeft: [-.04, 0], ArrowRight: [.04, 0] }[event.key];
          if (offset) { event.preventDefault(); change(current => ({ ...current, x: current.x + offset[0], y: current.y + offset[1] })); }
        }} />
      <span aria-hidden="true" className="profile-photo-guide"><i /></span>
    </div>
    <div className="profile-photo-tools">
      <canvas ref={preview} width="128" height="128" role="img" aria-label="Live circular preview" />
      <label>Zoom<input type="range" min="1" max="5" step=".01" value={crop.zoom} onChange={event => zoomTo(Number(event.target.value))} /></label>
      <button type="button" onClick={() => change(current => ({ ...current, turns: (current.turns + 1) % 4, x: -current.y, y: current.x }))}>Rotate 90°</button>
      <button type="button" onClick={() => setCrop(original)}>Reset</button>
    </div>
    <div className="profile-photo-actions"><button type="button" onClick={cancel}>Cancel</button><button type="button" onClick={finish}>Use photo</button></div>
  </Modal>;
}

function Webcam({ close, choose }) {
  const video = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let stream;
    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false });
        if (disposed) { stream.getTracks().forEach(track => track.stop()); return; }
        video.current.srcObject = stream;
      } catch { if (!disposed) setError('Camera unavailable. Allow camera access to set your profile picture, or choose from gallery.'); }
    }
    start();
    return () => { disposed = true; stream?.getTracks().forEach(track => track.stop()); };
  }, []);
  function take() {
    const canvas = document.createElement('canvas');
    canvas.width = video.current.videoWidth; canvas.height = video.current.videoHeight;
    canvas.getContext('2d').drawImage(video.current, 0, 0);
    canvas.toBlob(blob => { if (blob) choose(new File([blob], 'camera.jpg', { type: 'image/jpeg' })); }, 'image/jpeg', .95);
  }
  return <Modal onCancel={close}><h2>Take a photo</h2><p>Allow camera access to set your profile picture.</p>
    {error && <p role="alert">{error}</p>}<video ref={video} autoPlay muted playsInline onLoadedData={() => setReady(true)} />
    <div className="profile-photo-actions"><button type="button" onClick={close}>Cancel</button><button type="button" onClick={take} disabled={!ready}>Take a photo</button></div>
  </Modal>;
}

export function useProfilePhotoUpload(onSaved) {
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoNotice, setPhotoNotice] = useState('');
  const [failedPhoto, setFailedPhoto] = useState(undefined);
  async function savePhoto(photo) {
    if (photoBusy) return;
    setPhotoBusy(true); setPhotoNotice(''); setFailedPhoto(undefined);
    try {
      await api.put('/workday/photo', { photo });
      onSaved(photo);
      setPhotoNotice(photo ? 'Profile picture updated ✓' : 'Profile picture removed.');
    } catch {
      setFailedPhoto(photo); setPhotoNotice('Upload failed. Try again.');
    } finally { setPhotoBusy(false); }
  }
  return { photoBusy, photoNotice, failedPhoto, savePhoto };
}

export default function ProfilePhoto({ photo, onChange, disabled, busy, fallback, announceUpload = true, notice, retry }) {
  const [view, setView] = useState('');
  const [image, setImage] = useState(null);
  const [error, setError] = useState('');
  const [decoding, setDecoding] = useState(false);
  const gallery = useRef(null);
  const camera = useRef(null);
  const generation = useRef(0);
  useEffect(() => () => image?.close(), [image]);
  useEffect(() => () => { generation.current++; }, []);
  async function choose(file) {
    setView('');
    if (!file) return;
    const attempt = ++generation.current;
    setError(''); setDecoding(true);
    try {
      const decoded = await decode(file);
      if (generation.current === attempt) setImage(decoded);
      else decoded.close();
    } catch (failure) {
      if (generation.current === attempt) setError(failure.message);
    } finally { if (generation.current === attempt) setDecoding(false); }
  }
  function select(event) { choose(event.target.files?.[0]); event.target.value = ''; }
  return <div className="profile-photo-control">
    <button type="button" className="profile-photo-trigger" aria-label={photo ? 'Change profile picture' : 'Choose profile picture'}
      disabled={disabled || busy || decoding} onClick={() => { setError(''); setView('menu'); }}>
      {photo || fallback ? <img src={photo || fallback} alt={photo ? "" : "Shikshavertex logo"} className={photo ? undefined : "profile-photo-logo"} /> : <Camera aria-hidden="true" />}
      {busy || decoding ? <span className="profile-photo-spinner" aria-hidden="true" /> : <span className="profile-photo-camera"><Camera size={15} aria-hidden="true" /></span>}
    </button>
    <input hidden ref={gallery} type="file" accept={accept} onChange={select} />
    <input hidden ref={camera} type="file" accept="image/*" capture="user" onChange={select} />
    {busy && announceUpload && <p role="status">Uploading profile picture…</p>}{decoding && <p role="status">Opening photo…</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role={retry ? 'alert' : 'status'}>{notice}</p>}
    {retry && <button type="button" disabled={busy} onClick={retry}>Try again</button>}
    {image && <Crop image={image} cancel={() => setImage(null)} save={data => { setImage(null); onChange(data); }} />}
    {view === 'menu' && <Modal onCancel={() => setView('')}><h2>Profile picture</h2>
      <div className="profile-photo-picker"><button type="button" onClick={() => {
        if (navigator.mediaDevices?.getUserMedia && !window.webkit?.messageHandlers?.attendance && !window.matchMedia?.('(pointer: coarse)').matches) setView('webcam');
        else { setView(''); camera.current.click(); }
      }}>Take a photo</button><button type="button" onClick={() => { setView(''); gallery.current.click(); }}>Choose from gallery</button>
      {photo && <button type="button" onClick={() => setView('remove')}>Remove photo</button>}
      <button type="button" onClick={() => setView('')}>Cancel</button></div></Modal>}
    {view === 'remove' && <Modal onCancel={() => setView('')}><h2>Remove photo?</h2><p>Your profile will show the default picture.</p>
      <div className="profile-photo-actions"><button type="button" onClick={() => setView('')}>Cancel</button>
        <button type="button" onClick={() => { setView(''); onChange(null); }}>Remove photo</button></div></Modal>}
    {view === 'webcam' && <Webcam close={() => setView('')} choose={choose} />}
  </div>;
}
