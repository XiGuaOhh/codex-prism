/* Codex Prism · GPL-3.0-only · Modified 2027-01-01 by XiGuaOhh. */
/* Codex Prism · GPL-3.0-only · Files are selected by the normalized config, never by an arbitrary path. */
import fs from 'node:fs';
import { resolveWallpaperFilePath } from '../config/store.mjs';
import { SPECTRUM, readSpectrumAsset, spectrumVideo, spectrumReading } from '../config/spectrum.mjs';

export function activeMediaKey(cfg, homeDir) {
  const wp = cfg.wallpaper;
  if (!cfg.enabled || !wp.enabled || wp.scene || !wp.file) return '';
  if (wp.file === SPECTRUM.file) return SPECTRUM.file + (cfg.smartVideo ? '' : ':single');
  const full = resolveWallpaperFilePath(wp.file, homeDir);
  if (!full) return '';
  try {
    const st = fs.statSync(full);
    return wp.file + ':' + st.size + ':' + Math.trunc(st.mtimeMs);
  } catch {
    return '';
  }
}

export function selectWallpaperFile(wallpaper, patch) {
  const selected = patch.file === SPECTRUM.file ? SPECTRUM : wallpaper.library.find(x => x.file === patch.file);
  for (const field of ['library', 'file', 'mime', 'kind', 'name']) delete patch[field];
  if (selected) Object.assign(patch, selected);
}

// Only our two hash-checked files use this 12 x 1 s fragmented layout.
// Read top-level box lengths once instead of scanning large blobs in each renderer.
function boundaries(bytes) {
  const offsets=[];
  for(let at=0; at<bytes.length;) {
    const length=bytes.readUInt32BE(at);
    if (length<8 || at+length>bytes.length) throw new Error('Invalid Spectrum fragment');
    if (bytes.toString('ascii',at+4,at+8)==='moof') offsets.push(at);
    at+=length;
  }
  if (offsets.length!==12) throw new Error('Unexpected Spectrum duration');
  return [...offsets,bytes.length];
}

// Keep only one encoded slice in flight. A local import need not be read
// into a second full-size buffer in the daemon.
const chunkBytes=150_000;
function* slices(data) {
  for(let offset=0;offset<data.length;offset+=chunkBytes)
    yield data.toString('base64',offset,offset+chunkBytes);
}
async function* localSlices(path) {
  const stream=fs.createReadStream(path,{highWaterMark:chunkBytes});
  for await(const part of stream) yield part.toString('base64');
}

export async function transferWallpaper(session, cfg, homeDir) {
  const file=cfg.wallpaper.file, queue='window.__codexPrismIncomingMedia';
  async function send(chunks,low=false) {
    if(session.sendMediaChunks)return session.sendMediaChunks(chunks,low);
    const target=low ? queue+'.low' : queue;
    for await(const chunk of chunks)
      await session.evaluate(target+'.push('+JSON.stringify(chunk)+'); true;');
  }
  const modern=await session.evaluate(queue+' = []; typeof window.__codexPrismApplyHostState?.mediaPart==="function";');
  try {
    if(file!==SPECTRUM.file) {
      await send(localSlices(resolveWallpaperFilePath(file,homeDir)));
      return;
    }
    // A local blob avoids sending either movie through JSON. Older UIs,
    // detached windows and clients blocking blob reads keep the slice path.
    let direct=modern===true && typeof session.spectrumURL==='function';
    async function track(asset,low) {
      const bytes=readSpectrumAsset(asset);
      if(!bytes)return null;
      const cuts=boundaries(bytes);
      if(direct){
        const target=low ? queue+'.low' : queue;
        try {
          const url=await session.spectrumURL(low);
          if(!url.startsWith('blob:'))throw Error('Invalid Spectrum URL');
          const loaded=await session.evaluate(`(async()=>{
            const url=${JSON.stringify(url)}, parts=${target};
            try {
              const response=await fetch(url,{credentials:'omit',redirect:'error'});
              const blob=await response.blob();
              if(!response.ok || blob.size!==${asset.size} || ${target}!==parts)return false;
              parts.push(blob);
              return true;
            } finally { URL.revokeObjectURL(url); }
          })()`,{awaitPromise:true});
          if(loaded===true)return cuts;
        } catch { /* Native file delivery is optional. */ }
        direct=false;
        await session.evaluate(target+'=[]; true;');
      }
      await send(slices(bytes),low);
      return cuts;
    }
    const main=await track(spectrumVideo,false);
    if(!main)return;
    await session.evaluate(queue+'.low=[]; true;');
    const low=cfg.smartVideo ? await track(spectrumReading,true) : null;
    await session.evaluate(queue+'.index='+JSON.stringify([main,low])+'; true;');
  } catch(error) {
    try { await session.evaluate('delete '+queue+'; true;'); } catch {}
    throw error;
  }
}
