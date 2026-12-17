import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs';
import { unlink, link, open } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { field, requireValue } from './model.mjs';

const max = 8 * 1024 ** 3;
export async function checksum(path) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
}
export async function probe(file, tool = 'ffprobe') {
  const fd = await open(file, 'r+');
  const header = Buffer.alloc(16);
  try {
    await fd.read(header);
    await fd.sync();
  } finally {
    await fd.close();
  }
  let demux, type;
  if (header.toString('ascii', 4, 8) === 'ftyp') [demux, type] = ['mov', 'video/mp4'];
  if (header.readUInt32BE(0) === 0x89504e47) [demux, type] = ['png_pipe', 'image/png'];
  if (header.readUInt16BE(0) === 0xffd8) [demux, type] = ['jpeg_pipe', 'image/jpeg'];
  requireValue(demux, 'Choose an MP4, PNG or JPEG file.', 415);
  try {
    const { stdout } = await promisify(execFile)(
      tool,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-threads',
        '1',
        '-f',
        demux,
        '-show_entries',
        'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,codec_name,pix_fmt,channels,start_time,duration:stream_disposition=attached_pic:stream_side_data=rotation:format=duration',
        '-of',
        'json',
        file,
      ],
      { windowsHide: true, timeout: 15000 },
    );
    const { streams, format } = JSON.parse(stdout);
    const stream = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const audio = streams.filter((s) => s.codec_type === 'audio');
    let { width, height } = stream;
    if (stream.side_data_list?.some((s) => Math.abs(s.rotation) === 90)) [width, height] = [height, width];
    const seconds = demux === 'mov' ? Number(format.duration) : 0;
    if (!(width > 0 && height > 0 && Number.isFinite(seconds) && (demux !== 'mov' || seconds > 0)))
      throw Error();
    const base = { width, height, seconds, type };
    if (!seconds) return base;
    const rate = (s) => {
      const [a, b] = s.split('/').map(Number);
      return b && a / b > 0 && a / b <= 1000 ? a / b : 0;
    };
    const fps = rate(stream.avg_frame_rate),
      nominal = rate(stream.r_frame_rate);
    const frames = Number(stream.nb_frames) || Math.round(fps * Number(stream.duration || seconds));
    const variable = !fps || Math.abs(nominal - fps) > 0.001 || !Number.isSafeInteger(frames) || frames < 1;
    return {
      ...base,
      fps,
      frames,
      variable,
      start: Number(stream.start_time) || 0,
      frameRate: stream.r_frame_rate,
      avgFrameRate: stream.avg_frame_rate,
      codec: stream.codec_name,
      pixelFormat: stream.pix_fmt,
      audio: audio.map((s) => ({ codec: s.codec_name, channels: s.channels })),
    };
  } catch (e) {
    if (e.code === 'ENOENT') requireValue(false, 'Install ffprobe to inspect media.', 503);
    requireValue(false, 'Could not read media dimensions or video duration.', 415);
  }
}

export async function receive(req, folder, name, brand, tool) {
  field(name, 'file name', 250);
  requireValue(!/[\\/\x00-\x1f]/.test(name), 'Choose a file name without a path.');
  const bytes = Number(req.headers['content-length']);
  requireValue(
    Number.isSafeInteger(bytes) && bytes > 0 && bytes <= max,
    'Provide a file up to 8 GiB with a known length.',
    413,
  );
  const id = randomUUID(),
    temp = join(folder, id + '.part');
  const digest = createHash('sha256');
  try {
    req.on('data', (chunk) => digest.update(chunk));
    await pipeline(req, createWriteStream(temp, { flags: 'wx' }));
    const info = await probe(temp, tool),
      hash = digest.digest('hex'),
      target = join(folder, hash);
    try {
      await link(temp, target);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      requireValue((await checksum(target)) === hash, 'Existing media failed integrity check.', 409);
    }
    return { id, brand, name, bytes, hash, ...info };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function stream(req, res, folder, m) {
  const file = join(folder, m.hash);
  requireValue(existsSync(file) && statSync(file).size === m.bytes, 'Media is missing or damaged.', 409);
  let start = 0,
    end = m.bytes - 1;
  const range = req.headers.range;
  if (range) {
    const pair = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!pair || (!pair[1] && !pair[2]))
      return res.writeHead(416, { 'Content-Range': 'bytes */' + m.bytes }).end();
    if (pair[1]) {
      start = Number(pair[1]);
      if (pair[2]) end = Math.min(end, Number(pair[2]));
    } else start = Math.max(0, m.bytes - Number(pair[2]));
    if (start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + m.bytes }).end();
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + m.bytes);
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Length': end - start + 1,
    'Content-Type': m.type,
    'Accept-Ranges': 'bytes',
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file, { start, end }), res);
}
