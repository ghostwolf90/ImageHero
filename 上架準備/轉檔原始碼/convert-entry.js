import UPNG from 'upng-js';
import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import { parseGIF, decompressFrames } from 'gifuct-js';

function encodeGif(frames, width, height, delays) {
  const gif = GIFEncoder();
  frames.forEach((frame, index) => {
    const pixels = frame instanceof Uint8Array ? frame : new Uint8Array(frame.buffer || frame);
    const palette = quantize(pixels, 256, { format: 'rgba4444', oneBitAlpha: true });
    const indexed = applyPalette(pixels, palette, 'rgba4444');
    const transparentIndex = palette.findIndex(color => color[3] === 0);
    gif.writeFrame(indexed, width, height, {
      palette, delay: Math.max(20, Math.round(delays[index] || 100)),
      transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex),
      dispose: 2, repeat: 0
    });
  });
  gif.finish();
  return gif.bytes();
}

function decodePng(buffer) {
  const png = UPNG.decode(buffer);
  const frames = UPNG.toRGBA8(png).map(frame => new Uint8Array(frame));
  const delays = png.frames && png.frames.length > 1 ? png.frames.map(frame => frame.delay || 100) : [0];
  return { width: png.width, height: png.height, frames, delays };
}

function decodeGif(buffer) {
  const gif = parseGIF(buffer);
  const patches = decompressFrames(gif, true);
  const width = gif.lsd.width, height = gif.lsd.height;
  const canvas = new Uint8ClampedArray(width * height * 4);
  const frames = [], delays = [];
  let previous = null, saved = null;
  for (const frame of patches) {
    if (previous?.disposalType === 2) {
      const { top, left, width: w, height: h } = previous.dims;
      for (let y = top; y < top + h && y < height; y++) {
        canvas.fill(0, (y * width + left) * 4, (y * width + Math.min(left + w, width)) * 4);
      }
    } else if (previous?.disposalType === 3 && saved) {
      canvas.set(saved);
    }
    saved = frame.disposalType === 3 ? canvas.slice() : null;
    const { top, left, width: w, height: h } = frame.dims;
    const patch = frame.patch;
    for (let y = 0; y < h && top + y < height; y++) {
      for (let x = 0; x < w && left + x < width; x++) {
        const src = (y * w + x) * 4;
        if (patch[src + 3] === 0) continue;
        const dst = ((top + y) * width + left + x) * 4;
        canvas.set(patch.subarray(src, src + 4), dst);
      }
    }
    frames.push(new Uint8Array(canvas));
    delays.push(frame.delay || 100);
    previous = frame;
  }
  return { width, height, frames, delays };
}

// Area sampling uses alpha-weighted color averages to preserve transparent edges.
function resizeFrame(source, width, height, targetWidth, targetHeight) {
  const output = new Uint8Array(targetWidth * targetHeight * 4);
  const scaleX = width / targetWidth, scaleY = height / targetHeight;
  for (let y = 0; y < targetHeight; y++) {
    const top = y * scaleY, bottom = Math.min(height, top + scaleY);
    for (let x = 0; x < targetWidth; x++) {
      const left = x * scaleX, right = Math.min(width, left + scaleX);
      let red = 0, green = 0, blue = 0, alpha = 0, area = 0;
      for (let sy = Math.floor(top); sy < Math.ceil(bottom); sy++) {
        const overlapY = Math.min(bottom, sy + 1) - Math.max(top, sy);
        for (let sx = Math.floor(left); sx < Math.ceil(right); sx++) {
          const weight = overlapY * (Math.min(right, sx + 1) - Math.max(left, sx));
          const index = (sy * width + sx) * 4;
          const opacity = source[index + 3] * weight;
          red += source[index] * opacity;
          green += source[index + 1] * opacity;
          blue += source[index + 2] * opacity;
          alpha += opacity;
          area += weight;
        }
      }
      const dest = (y * targetWidth + x) * 4;
      if (alpha > 0) {
        output[dest] = Math.round(red / alpha);
        output[dest + 1] = Math.round(green / alpha);
        output[dest + 2] = Math.round(blue / alpha);
      }
      output[dest + 3] = Math.round(alpha / area);
    }
  }
  return output;
}

function resizeImage(buffer, maxSide) {
  const bytes = new Uint8Array(buffer);
  const gif = bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70;
  const png = bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  if ((!gif && !png) || !maxSide) return null;
  const image = gif ? decodeGif(buffer) : decodePng(buffer);
  const long = Math.max(image.width, image.height);
  if (long <= maxSide) return null;
  const scale = maxSide / long;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const frames = image.frames.map(frame => resizeFrame(frame, image.width, image.height, width, height));
  if (frames.length > 1) return { bytes: encodeGif(frames, width, height, image.delays), type: 'image/gif', ext: 'gif' };
  return { bytes: new Uint8Array(UPNG.encode([frames[0].buffer], width, height, 0)), type: 'image/png', ext: 'png' };
}

// Keep the legacy exported API available to older callers and build comparisons.
globalThis.__gcsApngToGif = buffer => {
  const image = decodePng(buffer);
  return image.frames.length <= 1 ? { animated: false } : { animated: true, gif: encodeGif(image.frames, image.width, image.height, image.delays) };
};
globalThis.__gcsResizeImage = resizeImage;
globalThis.__gcsEncodeGif = encodeGif;
