'use strict';
const Speech = (() => {
  // Hash every byte in bounded blocks. The version identifies the block layout.
  async function fingerprint(blob) {
    const block = 2 ** 20;
    const hashes = new Uint8Array(Math.ceil(blob.size / block) * 32);
    for (let offset = 0; offset < blob.size; offset += block) {
      const bytes = await blob.slice(offset, offset + block).arrayBuffer();
      hashes.set(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), offset / block * 32);
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', hashes));
    return 'blocks1-' + Array.from(digest, byte => byte.toString(16).padStart(2,'0')).join('');
  }

  const rates = [44100,48000,32000];
  const mpeg1 = [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320];
  const mpeg2 = [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
  function frame(bytes, i) {
    const b = bytes[i+1], c = bytes[i+2], version = (b >> 3) & 3;
    if (bytes[i] !== 255 || (b & 230) !== 226 || version === 1) return;
    const rate = rates[(c >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const kbps = (version === 3 ? mpeg1 : mpeg2)[c >> 4];
    if (!rate || !kbps) return;
    const seconds = (version === 3 ? 1152 : 576) / rate;
    return {seconds, length: Math.floor(seconds * kbps * 125) + ((c >> 1) & 1)};
  }

  // A sparse time-to-byte index works for both VBR and CBR Layer III.
  async function index(blob, duration, stopped) {
    const head = new Uint8Array(await blob.slice(0,10).arrayBuffer());
    let pos = head[0] === 73 && head[1] === 68 && head[2] === 51
      ? 10 + head.slice(6).reduce((n,v) => n * 128 + (v & 127),0) : 0;
    const points = [];
    let seconds = 0, synced = false;
    while (pos + 4 < blob.size) {
      if (stopped()) return;
      const base = pos;
      const bytes = new Uint8Array(await blob.slice(base,base + 524288 + 2048).arrayBuffer());
      const limit = Math.min(524288,bytes.length - 4);
      while (pos - base < limit) {
        const i = pos - base, f = frame(bytes,i);
        if (!f || (!synced && !frame(bytes,i + f.length))) {
          synced = false;
          pos++;
          continue;
        }
        synced = true;
        if (!points.length || seconds - points.at(-1).seconds >= .25) points.push({seconds,pos});
        pos += f.length;
        seconds += f.seconds;
      }
    }
    if (!points.length || Math.abs(seconds - duration) > Math.max(.6,duration * .001)) {
      throw Error('MP3 프레임과 재생 시간이 일치하지 않습니다. 표준 MP3 파일을 선택하세요.');
    }
    return points;
  }

  async function decode(blob, points, from, to) {
    const first = points.findLast(p => p.seconds <= Math.max(0,from - .4)) || points[0];
    const last = points.find(p => p.seconds > to + .3);
    const bytes = await blob.slice(first.pos,last?.pos ?? blob.size).arrayBuffer();
    const context = new OfflineAudioContext(1,1,16000);
    const audio = await context.decodeAudioData(bytes);
    const offset = Math.round((from - first.seconds) * 16000);
    const length = Math.min(Math.round((to - from) * 16000), audio.length - offset);
    if (length <= 0) throw Error('이 구간을 디코딩할 수 없습니다.');
    const mono = new Float32Array(length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const channel = audio.getChannelData(c);
      for (let i = 0; i < length; i++) mono[i] += channel[i + offset] / audio.numberOfChannels;
    }
    return mono;
  }

  const normalize = s => s.toLowerCase().replace(/[^a-z0-9]/g,'');
  function merge(job, words, from, to, cut) {
    const incoming = [];
    for (const word of words) {
      const [a,b] = word.timestamp || [];
      if (!Number.isFinite(a) || !Number.isFinite(b) || !word.text.trim()) continue;
      const start = Math.max(from,from + a), end = Math.min(to,from + b);
      if (end <= start || (start+end)/2 >= cut) continue;
      incoming.push({start,end,text:word.text.trim()});
    }
    // Match a suffix in the shared context before falling back to the time seam.
    const tail = job.tail || [];
    let skip = incoming.findIndex(w => (w.start+w.end)/2 >= job.cursor);
    if (skip < 0) skip = incoming.length;
    outer: for (let n = Math.min(tail.length,8); n >= 1; n--) {
      for (let k = 0; k+n <= incoming.length; k++) {
        const last = incoming[k+n-1];
        if (Math.abs(last.end - tail.at(-1).end) > (n === 1 ? .35 : 1)) continue;
        if (tail.slice(-n).every((w,j)=>normalize(w.text) === normalize(incoming[k+j].text))) {
          skip = k+n;
          break outer;
        }
      }
    }
    const accepted = incoming.slice(skip);
    job.tail = tail.concat(accepted).slice(-8);
    for (const w of accepted) {
      const prev = job.lines.at(-1);
      const join = prev && !prev.closed && w.start - prev.end < 1.3 &&
        !/^questions?$/i.test(w.text) && !prev.edited;
      if (join) {
        prev.text += ' ' + w.text;
        prev.end = Math.max(prev.end,w.end);
      } else {
        job.lines.push({...w});
      }
      job.lines.at(-1).closed = /[.?!]["']?$/.test(w.text);
    }
    job.cursor = cut;
  }

  const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const ones = 'zero one two three four five six seven eight nine'.split(' ');
  function number(s) {
    if (/^\d+$/.test(s)) return Number(s);
    if (s === 'one hundred' || s === 'a hundred') return 100;
    const [a,b] = s.split(' ');
    return tens.indexOf(a) * 10 + (b ? ones.indexOf(b) : 0);
  }
  const token = '(\\d{2,3}|(?:one|a) hundred|(?:thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (?:one|two|three|four|five|six|seven|eight|nine))?)';
  const cue = new RegExp('^questions? (?:numbers? )?' + token + ' (?:through|to|thru) ' + token + '\\b');
  function detect(lines, duration) {
    const marks = Array.from({length:23},(_,i)=>({
      part:i<13?3:4, first:32+i*3, last:34+i*3, cue:null, talk:null, end:null, status:'missing'
    }));
    let previous = -1;
    lines.forEach((line,k)=>{
      if (!/^questions?\b/i.test(line.text.trim())) return;
      const phrase = lines.slice(k,k+3).map(l=>l.text).join(' ').toLowerCase()
        .replace(/(\d)\s*[-–—]\s*(\d)/g,'$1 through $2').replace(/[^a-z0-9]+/g,' ').trim();
      const found = cue.exec(phrase);
      if (!found) return;
      const first = number(found[1]), i = (first-32)/3;
      const mark = marks[i];
      if (!mark || number(found[2]) !== first+2) return;
      if (mark.cue !== null) { mark.status = 'check'; return; }
      mark.cue = line.start;
      mark.status = i > previous && /^questions?\b/.test(phrase) &&
        /^(?:refer|refers|are based|will be based) (?:to|on) (?:the )?following\b/.test(phrase.slice(found[0].length).trim()) ? 'found' : 'check';
      if (i < previous && marks[previous]) marks[previous].status = 'check';
      previous = i;
      const finish = lines.slice(k,k+3).findIndex(l=>/\bfollowing\b/i.test(l.text) && l.closed && (l===line || !/^questions?\b/i.test(l.text)));
      const next = lines[k+finish+1];
      if (finish >= 0 && next && !/^questions?\b/i.test(next.text) && next.start > mark.cue &&
          next.start - mark.cue < 18) mark.talk = next.start;
    });
    marks.forEach((m,i)=>{
      if (m.status !== 'found') return;
      const next = marks[i+1];
      if (next?.status === 'found' && next.cue > m.cue) m.end = next.cue;
      if (i === 22 && duration > m.cue) m.end = duration;
      if (m.talk >= m.end && m.end !== null) m.talk = null;
    });
    return marks;
  }
  return {fingerprint,index,decode,merge,detect};
})();
if (typeof module !== 'undefined') module.exports = Speech;
