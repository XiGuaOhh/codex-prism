/* Codex Prism · GPL-3.0-only · Modified 2027-01-02 by XiGuaOhh. */
/* Codex Prism · GPL-3.0-only · Modified 2027-01-01 by XiGuaOhh. */
/* Codex Prism · GPL-3.0-only · Modified 2026-12-21 by XiGuaOhh for v0.3.11. */
/* Codex Prism · GPL-3.0-only · Modified 2026-12-21 by XiGuaOhh for Wallpaper Engine support. */
/* Codex Prism · GPL-3.0-only · Modified 2026-12-20. Rendering optimizations by wmy5555 (#13). */
/* Codex Prism — Static Image & Live Video Wallpaper Runtime Module
 * Licensed under GPL-3.0-only
 */
// Adapted for built-in scenes and a multi-image library, 2026-12-14.
  'use strict';

  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
  const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

  function mountWallpaperEngine({ doc = document, win = window } = {}) {
    let layer = null;
    let mediaEl = null;
    let dimEl = null;
    let objectUrl = null;
    let spectrumTracks = null, reading = false;
    let stream = null, capped = null, cancelPrime = null;
    let currentKind = 'none';
    let currentFile = '';
    let pauseOnBlur = true, scrolling = false, typing = false;
    let activeEnabled = false;
    let destroyed = false;

    const cleanup = [];
    const listen = (t, type, fn, opts) => {
      t.addEventListener(type, fn, opts);
      cleanup.push(() => t.removeEventListener(type, fn, opts));
    };

    function syncReading() {
      const low = reading && config.smartVideo && !doc.hidden && !mediaEl?.paused;
      stream?.rate(low);
      if (!low || stream || mediaEl?.tagName !== 'VIDEO') {
        capped?.dispose(); capped=null;
      } else capped ||= capImportedVideo(mediaEl);
    }

    function hintScene() {
      if (!mediaEl) return;
      mediaEl.__cpTypingBudget = typing && config.adaptiveFps && !config.inputPriority;
      mediaEl.__cpScrollBudget = scrolling && config.adaptiveFps && !config.freezeOnScroll;
    }
    function syncVideoPlayback() {
      if (!mediaEl) return;
      hintScene();
      const busy = (typing && config.inputPriority) || (scrolling && config.freezeOnScroll);
      const away = (pauseOnBlur || config.blurSaver) && (doc.hidden || !doc.hasFocus());
      const paused=!!(!activeEnabled || busy || away || (config.deepSleep && doc.hidden));
      if (mediaEl.tagName !== 'VIDEO') {
        mediaEl.__cpPresentationPaused=paused;
        return;
      }
      if (paused) {
        try { mediaEl.pause(); } catch {}
      } else {
        if (cancelPrime && !doc.hidden) return;
        if (!mediaEl.paused) return syncReading();
        try { Promise.resolve(mediaEl.play()).catch(() => {}); } catch {}
      }
      syncReading();
    }

    listen(doc, 'visibilitychange', syncVideoPlayback);
    listen(win, 'blur', syncVideoPlayback);
    listen(win, 'focus', syncVideoPlayback);

    function ensureLayer() {
      if (destroyed) return null;
      if (layer && layer.isConnected) return layer;
      layer = doc.getElementById('codex-prism-wallpaper-layer');
      if (!layer) {
        layer = doc.createElement('div');
        layer.id = 'codex-prism-wallpaper-layer';
        layer.setAttribute('aria-hidden', 'true');
        dimEl = doc.createElement('div');
        dimEl.className = 'cp-wp-dim';
        layer.appendChild(dimEl);
        (doc.body || doc.documentElement).prepend(layer);
      } else {
        dimEl = layer.querySelector('.cp-wp-dim');
      }
      return layer;
    }

    // A fast local transfer can reach the first video frame while the
    // initial wallpaper tint is still repainting the transcript. Let that
    // paint finish before starting the clock, then check pause rules again.
    function primeSpectrum(video) {
      let frame;
      const finish=()=>{
        if(cancelPrime!==cancel)return;
        cancel();
        syncVideoPlayback();
      };
      const ready=()=>{
        // After a long paint, queued frame callbacks can run back to back.
        // Allow one full 60 Hz frame for the first video surface to settle.
        const start=win.performance.now();
        const paint=()=>{
          if(win.performance.now()-start>=17)finish();
          else frame=win.requestAnimationFrame(paint);
        };
        frame=win.requestAnimationFrame(paint);
      };
      const timer=win.setTimeout(finish,3000);
      const cancel=()=>{
        video.removeEventListener('canplay',ready);
        win.clearTimeout(timer);
        if(frame!=null)win.cancelAnimationFrame(frame);
        cancelPrime=null;
      };
      cancelPrime=cancel;
      video.addEventListener('canplay',ready,{once:true});
    }

    function stopStream() {
      cancelPrime?.();
      capped?.dispose(); capped=null;
      stream?.dispose();
      stream = null;
    }

    function removeLayer() {
      stopStream();
      if (mediaEl) {
        try { if (typeof mediaEl.pause === 'function') mediaEl.pause(); } catch {}
        mediaEl.remove();
        mediaEl = null;
      }
      if (layer) {
        layer.remove();
        layer = null;
      }
      dimEl = null;
    }

    function revokeUrl() {
      stopStream();
      spectrumTracks = null;
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch {}
        objectUrl = null;
      }
    }

    function apply(cfg) {
      if (destroyed) return;
      const wp = cfg?.wallpaper || {};
      pauseOnBlur = wp.pauseOnBlur !== false;
      const rootEl = doc.documentElement;

      rootEl.style.setProperty('--codex-prism-dim', String((Number(wp.dim ?? 28)) / 100));
      const blur = Number(wp.blur ?? 3);
      rootEl.style.setProperty('--codex-prism-blur', `${blur}px`);
      rootEl.style.setProperty('--codex-prism-panel-alpha', String((Number(wp.panelAlpha ?? 56)) / 100));
      rootEl.style.setProperty('--codex-prism-bubble-alpha', String((Number(wp.bubbleAlpha ?? 54)) / 100));
      rootEl.style.setProperty('--codex-prism-conv-overlay', String((Number(wp.convOverlay ?? 18)) / 100));
      rootEl.style.setProperty('--codex-prism-fit', wp.fit === 'contain' ? 'contain' : 'cover');
      rootEl.style.setProperty('--codex-prism-pos', wp.position || 'center');

      const useScene = Boolean(wp.scene);
      const ready = currentFile === wp.file && objectUrl && currentKind !== 'none';
      const spectrum = !useScene && wp.file === catalogs.spectrum.file;
      const showPoster = spectrum && !ready && catalogs.videoPreview;
      activeEnabled = Boolean(cfg.enabled && wp.enabled && (useScene || ready || showPoster));
      setAttr(rootEl,'data-codex-prism-wallpaper',activeEnabled ? '1' : '0');

      if (!activeEnabled) {
        removeLayer();
        return;
      }

      const hostLayer = ensureLayer();
      if (!hostLayer) return;
      hostLayer.toggleAttribute('data-sharp', blur === 0);
      const wantTag = !useScene && ready && currentKind === 'video' ? 'VIDEO' : 'IMG';
      if (!mediaEl || mediaEl.tagName !== wantTag) {
        stopStream();
        mediaEl?.pause?.();
        mediaEl?.remove();
        mediaEl = doc.createElement(wantTag === 'VIDEO' ? 'video' : 'img');
        mediaEl.className = 'cp-wp-media';
        mediaEl.alt = '';
        if (wantTag === 'VIDEO') {
          mediaEl.muted = true;
          mediaEl.loop = true;
          // Playback is controlled by syncVideoPlayback, including while the window is hidden.
          mediaEl.preload = 'auto';
          mediaEl.playsInline = true;
        }
        hostLayer.insertBefore(mediaEl, dimEl || null);
      }
      const key = wp.scene || wp.file;
      const mediaSrc = showPoster || objectUrl;
      if (mediaEl.dataset.source !== key || (!useScene && mediaEl.src !== (stream?.url || mediaSrc))) {
        stopStream();
        mediaEl.dataset.source = key;
        if (wantTag === 'VIDEO') {
          if (spectrum && catalogs.videoPreview) mediaEl.poster = catalogs.videoPreview;
          else mediaEl.removeAttribute('poster');
        }
        if (wantTag === 'VIDEO' && spectrumTracks) {
          stream = spectrumStream(mediaEl, spectrumTracks, () => {
            stopStream();
            mediaEl.src = objectUrl;
            applyAll(false);
          });
          if(stream && !doc.hidden)primeSpectrum(mediaEl);
        }
        mediaEl.src = useScene ? sceneImage(wp.scene, true) : stream?.url || mediaSrc;
      }
      syncVideoPlayback();
    }

    // Stage the transfer only. The host applies the whole snapshot immediately
    // afterwards, including the video clock, pause rules and scene styles.
    function setMediaBlob(blob, mime, cfg, index, low) {
      if (destroyed) return;
      revokeUrl();
      currentFile = cfg.wallpaper.file;
      if (!blob) {
        currentKind = 'none';
        return;
      }
      const normMime = String(mime || blob.type || '').toLowerCase();
      if (ALLOWED_VIDEO_TYPES.has(normMime)) currentKind = 'video';
      else if (ALLOWED_IMAGE_TYPES.has(normMime)) currentKind = 'image';
      else {
        currentKind = 'none';
        return;
      }
      if (currentFile === catalogs.spectrum.file && index?.[0]) {
        spectrumTracks = [{data:blob, cuts:index[0]}, low && {data:low, cuts:index[1]}];
      }
      objectUrl = URL.createObjectURL(blob);
    }

    function getPreviewUrl(file) {
      return file && file === currentFile ? objectUrl : null;
    }

    function getKind() {
      return currentKind;
    }

    async function validateMediaFile(file) {
      if (!file) throw new Error('No file selected.');
      const mime = String(file.type || '').toLowerCase();
      const isVideo = ALLOWED_VIDEO_TYPES.has(mime);
      const isImage = ALLOWED_IMAGE_TYPES.has(mime);
      if (!isVideo && !isImage) {
        throw new Error('Supported formats: PNG, JPG, WebP, GIF, AVIF, MP4, WebM.');
      }
      const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
      if (file.size <= 0 || file.size > maxBytes) {
        throw new Error(`File size must be under ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      }
      const url = URL.createObjectURL(file);
      const source = doc.createElement(isImage ? 'img' : 'video');
      let timer;
      try {
        if (isImage) {
          source.src = url;
          await source.decode();
          if (!source.naturalWidth || source.naturalWidth * source.naturalHeight > 60_000_000) {
            throw new Error('Image exceeds 60 MP.');
          }
        } else {
          source.muted = true;
          await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Video timed out')), 10000);
            source.onloadeddata = resolve;
            source.onerror = () => reject(new Error('Video decode failed.'));
            source.src = url;
          });
        }
        const cv = doc.createElement('canvas');
        cv.width = 192;
        cv.height = 108;
        const width = source.naturalWidth || source.videoWidth;
        const height = source.naturalHeight || source.videoHeight;
        const scale = Math.max(cv.width / width, cv.height / height);
        cv.getContext('2d').drawImage(source, (192-width*scale)/2, (108-height*scale)/2, width*scale, height*scale);
        const thumb = cv.toDataURL('image/jpeg', .65).split(',')[1];
        return { mime, kind: isVideo ? 'video' : 'image', thumb };
      } finally {
        clearTimeout(timer);
        source.removeAttribute('src');
        URL.revokeObjectURL(url);
      }
    }

    function arrayBufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      if(bytes.toBase64)return bytes.toBase64();
      const chunk = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += chunk) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
      }
      return btoa(parts.join(''));
    }

    async function uploadMediaFile(file, sendHost) {
      const { mime, kind, thumb } = await validateMediaFile(file);
      // 150 kB encodes to the original 200,000-character wire format.
      // Only the final slice can have padding.
      const chunkSize = 150_000;
      const totalChunks = Math.ceil(file.size / chunkSize);
      const uploadId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      if (!sendHost({
        type: 'wallpaperStart',
        thumb,
        id: uploadId,
        name: String(file.name || `wallpaper.${kind === 'video' ? 'mp4' : 'png'}`).slice(0, 128),
        mime,
        totalChunks,
      })) throw new Error('offline');
      try {
        for (let i = 0; i < totalChunks; i++) {
          const part=await file.slice(i*chunkSize,(i+1)*chunkSize).arrayBuffer();
          if(!sendHost({type:'wallpaperChunk',id:uploadId,index:i,data:arrayBufferToBase64(part)}))
            throw new Error('offline');
        }
      } catch(error) {
        sendHost({type:'wallpaperCancel',id:uploadId});
        throw error;
      }
      sendHost({ type: 'wallpaperCommit', id: uploadId });
      return { mime, kind };
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const fn of cleanup.splice(0)) {
        try { fn(); } catch {}
      }
      removeLayer();
      sceneCache.clear();
      revokeUrl();
      const rootEl = doc.documentElement;
      rootEl.removeAttribute('data-codex-prism-wallpaper');
      for (const prop of Array.from(rootEl.style)) {
        if (prop.startsWith('--codex-prism-')) rootEl.style.removeProperty(prop);
      }
    }

    return {
      apply,
      setMediaBlob,
      reading(value) { reading=value; syncReading(); },
      typing(value) {
        typing = value;
        if (disposed || !mediaEl) return;
        // Do not call play/pause on a running wallpaper for an input hint.
        if (config.inputPriority) syncVideoPlayback();
        else hintScene();
      },
      scrolling(value) {
        scrolling = value;
        if (disposed) return;
        if (config.freezeOnScroll) syncVideoPlayback();
        else hintScene();
      },
      get media(){return activeEnabled ? mediaEl : null;},
      getPreviewUrl,
      getKind,
      uploadMediaFile,
      destroy,
    };
  }
