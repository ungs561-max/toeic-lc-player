'use strict';
const AI = (() => {
  const models = {
    tiny: {name:'Tiny.en', mb:[41,76], info:'가장 빠름 · 기본 정확도'},
    base: {name:'Base.en', mb:[77,146], info:'권장 · 속도와 정확도 균형'},
    small:{name:'Small.en',mb:[249,485],info:'느림 · 높은 정확도'}
  };
  const light = /Android|Mobile/i.test(navigator.userAgent) || navigator.deviceMemory <= 4 || navigator.hardwareConcurrency <= 4;
  let source, run, focus, restTimer, highlighted, displayed, lastChapter, lastMode;
  let lastResult;
  const status = message => $('aiStatus').textContent = message;
  const selectedModel = () => document.querySelector('input[name=model]:checked').value;
  const chosen = () => t?.ai?.full || t?.ai?.trial;
  const modelPrefix = key => 'https://huggingface.co/Xenova/whisper-' + key + '.en/';
  $('cpu').checked = light;
  $('models').innerHTML = Object.entries(models).map(([key,m]) =>
    '<div class="model"><label><input type="radio" name="model" value="'+key+'" '+
    (key === (light?'tiny':'base')?'checked':'')+'> Whisper '+m.name+
    '<small>'+m.info+' · 약 '+m.mb.join(' / ')+' MB (경량 / GPU)</small><small id="cache-'+key+'"></small></label>'+
    '<button data-remove="'+key+'">삭제</button></div>').join('');

  async function updateCache(remove) {
    try {
      const cache = await caches.open('transformers-cache');
      const keys = await cache.keys();
      for (const key of Object.keys(models)) {
        const list = keys.filter(r => r.url.startsWith(modelPrefix(key)));
        if (remove === key) await Promise.all(list.map(r=>cache.delete(r)));
        const variants = ['quantized','fp16'].filter(suffix =>
          ['encoder_model','decoder_model_merged'].every(name =>
            list.some(r=>r.url.endsWith('/'+name+'_'+suffix+'.onnx'))));
        $('cache-'+key).textContent = remove === key || !list.length ? '미설치' :
          variants.length ? '다운로드 완료 · '+variants.map(v=>v==='fp16'?'GPU':'경량').join(', ') : '일부 저장됨';
      }
    } catch { for (const key of Object.keys(models)) $('cache-'+key).textContent = '캐시 확인 불가'; }
  }
  $('models').onclick = e => {
    const key = e.target.dataset.remove;
    if (key && !run && confirm('Whisper '+models[key].name+'의 저장된 모델 파일을 삭제할까요?')) updateCache(key);
  };

  function controls() {
    for (const el of document.querySelectorAll('#models button,#models input,#trial,#full,#cpu')) el.disabled = !!run;
    $('activity').hidden = !run;
    $('resume').hidden = !!run || !t?.ai?.pending;
    $('analyze').textContent = run ? '분석 진행 보기' : 'AI 자동 분석';
    $('scriptOpen').hidden = !source || !chosen()?.lines.length || mode === 'exam';
  }
  function detach() {
    stopRun();
    endFocus();
    source = null;
    lastResult = null;
    $('analyze').hidden = $('scriptOpen').hidden = $('scriptPanel').hidden = $('aiPanel').hidden = true;
    $('preview').open = false;
    $('report').replaceChildren();
    $('partial').textContent = '';
    status('');
  }
  async function attach(blob, x, token) {
    if (x.ai && await Speech.fingerprint(blob) !== x.ai.hash) {
      if (token === generation) say('분석한 음원과 다릅니다. 같은 MP3를 선택하거나 새 TEST를 만드세요.');
      return false;
    }
    if (token !== generation || x !== t) return false;
    detach();
    source = blob;
    $('analyze').hidden = false;
    $('startAt').value = data.startAt || 'cue';
    controls();
    return true;
  }
  function refresh() {
    if (lastMode !== mode) $('scriptPanel').hidden = true;
    const changed = lastChapter !== chapter || lastMode !== mode;
    lastChapter = chapter;
    lastMode = mode;
    controls();
    if (changed) renderLines();
  }
  function preview(job) {
    $('partial').textContent = job?.lines.map(l=>time(l.start)+'  '+l.text).join('\n') || '인식된 문장이 없습니다.';
  }
  $('analyze').onclick = () => {
    $('aiPanel').hidden = false;
    updateCache();
    controls();
    const job = t.ai?.pending || lastResult || chosen();
    preview(job);
    if (!run) {
      status(t.ai?.pending ? '완료된 '+time(job.cursor)+' 위치부터 다시 시작할 수 있습니다.' : job ? summary(job) : '');
      report();
    }
  };
  $('aiClose').onclick = () => $('aiPanel').hidden = true;

  function stopRun() {
    if (!run) return;
    run.worker?.terminate();
    clearInterval(run.timer);
    run = null;
    controls();
  }
  function interrupt(message) {
    stopRun();
    status(message);
    updateCache();
  }
  $('pauseAI').onclick = () => interrupt('일시정지했습니다. 마지막으로 저장한 구간부터 이어서 분석할 수 있습니다.');
  $('cancelAI').onclick = () => interrupt('분석을 취소했습니다. 완료된 구간은 보관합니다.');
  $('resume').onclick = () => start(t.ai.pending.kind,true);
  $('trial').onclick = () => start('trial');
  $('full').onclick = () => start('full');

  function progress(state) {
    const job = state.job;
    if (!job) return;
    const done = job.cursor-job.start;
    const percent = Math.floor(100*done/(job.stop-job.start));
    $('processed').value = percent;
    $('percent').textContent = percent+'% · '+time(job.cursor)+' / '+time(job.duration)+' · 안내 '+job.marks.filter(m=>m.status==='found').length+'개';
    const elapsed = (performance.now()-state.started)/1000;
    const remaining = done ? time(job.seconds/done*(job.stop-job.cursor)) : '첫 구간 처리 중';
    $('eta').textContent = '경과 '+time(elapsed)+' · 예상 남은 시간 '+remaining;
  }
  function summary(job) {
    const done = job.cursor - job.start;
    return 'Whisper '+models[job.model].name+' · '+(job.kind==='trial'?'테스트':'전체')+
      ' 완료 · '+time(done)+' 분석 · 처리 시간 '+time(job.seconds)+' · '+(done/Math.max(.01,job.seconds)).toFixed(2)+
      '배속\n전체 예상 '+time(job.seconds*job.duration/done)+' (모델 준비 시간 제외)';
  }
  async function start(kind, resume=false) {
    if (run || !source || !Number.isFinite(audio.duration)) return say('음원이 준비된 뒤 다시 시도하세요.');
    if (!resume && t.ai?.pending && !confirm('저장된 미완료 분석을 새 분석으로 교체할까요?')) return;
    if (!resume && t.ai?.[kind] && !confirm('새 분석이 완료되면 같은 종류의 기존 스크립트와 문장 메모가 교체됩니다. 계속할까요?')) return;
    const start = kind==='trial' ? audio.currentTime : 0;
    const duration = audio.duration;
    if (!resume && duration-start<.5) return say('조금 앞선 위치에서 시작하세요.');
    const state = run = {started:performance.now(),loaded:{},blob:source};
    controls();
    $('download').value = $('processed').value = 0;
    $('device').textContent = '음원 확인 중';
    status('분석 준비 중');
    try {
      const hash = t.ai?.hash || await Speech.fingerprint(source);
      if (run !== state) return;
      t.ai ||= {hash};
      const job = state.job = resume ? t.ai.pending : {
        kind, model:selectedModel(), start, duration, cursor:start, seconds:0,
        stop:kind==='trial'?Math.min(duration,start+120):duration, lines:[],marks:[]
      };
      t.ai.pending = job;
      document.querySelector('input[value="'+job.model+'"][name=model]').checked = true;
      await checkpoint();
      if (run !== state) return;
      state.timer = setInterval(()=>progress(state),500);
      state.points = await Speech.index(source,duration,()=>run!==state);
      if (run !== state) return;
      const worker = state.worker = new Worker('./whisper-worker.js',{type:'module'});
      worker.onerror = e => { if (run === state) fail(e.message); };
      worker.onmessage = e => {
        if (run === state) receive(state,e.data).catch(err=>{if(run===state)fail(err.message)});
      };
      worker.postMessage({type:'init',model:job.model,cpu:$('cpu').checked});
      status('인식 엔진을 준비하고 있습니다.');
    } catch (err) { if (run === state) fail(err.message); }
  }

  function fail(reason) {
    interrupt('중단됨 · '+reason+'\n네트워크와 저장 공간을 확인하세요. 메모리가 부족하면 경량 모드 또는 Tiny.en으로 새 분석을 시작하세요.');
  }
  async function checkpoint() {
    try { await transaction('meta',store=>store.put(data,'library')); }
    catch { throw Error('저장 공간 부족으로 진행 상태를 기록할 수 없습니다.'); }
  }
  async function receive(state,msg) {
    const {job} = state;
    if (msg.type === 'failure') return fail(msg.message);
    if (msg.type === 'fallback') return status('GPU 실행 실패로 경량 WASM 모델을 준비합니다.');
    if (msg.type === 'backend') {
      state.loaded = {};
      state.gpu = msg.device === 'webgpu';
      $('device').textContent = 'Whisper '+models[job.model].name+' · '+msg.device.toUpperCase()+' 준비 중';
      return;
    }
    if (msg.type === 'download') {
      if (msg.loaded) state.loaded[msg.file] = msg.loaded;
      const bytes = Object.values(state.loaded).reduce((a,b)=>a+b,0);
      const percent = Math.min(99,Math.floor(bytes / (models[job.model].mb[+state.gpu]*10000)));
      $('download').value = percent;
      status('모델 다운로드 · '+percent+'%');
      return;
    }
    if (msg.type === 'result') {
      Speech.merge(job,msg.words,state.from,state.to,state.cut);
      job.seconds += (performance.now()-state.tick)/1000;
      job.marks = Speech.detect(job.lines,job.kind==='full' ? job.duration : null);
      preview(job);
      progress(state);
      if (job.cursor >= job.stop) {
        if (focus) audio.pause();
        endFocus();
        lastResult = job;
        t.ai[job.kind] = job;
        delete t.ai.pending;
        if (job.kind==='full') register(job);
        await checkpoint();
        if (run !== state) return;
        interrupt(summary(job));
        $('preview').open = job.kind === 'trial';
        draw();
        report();
        renderLines();
        return;
      }
      await checkpoint();
      if (run !== state) return;
    }
    if (msg.type === 'ready') {
      $('download').value = 100;
      $('device').textContent = 'Whisper '+models[job.model].name+' · '+(state.gpu?'WebGPU':'WASM')+' · 모델 준비 완료';
      updateCache();
    }
    status('영어 음성을 분석하고 있습니다.');
    state.tick = performance.now();
    state.from = Math.max(job.start,job.cursor-2);
    state.to = Math.min(job.stop,state.from+30);
    state.cut = state.to===job.stop ? state.to : state.to-2;
    const samples = await Speech.decode(state.blob,state.points,state.from,state.to);
    if (run !== state) return;
    const first = samples.findIndex(s=>Math.abs(s)>.0001);
    if (first < 0) return receive(state,{type:'result',words:[]});
    // Keep 100 ms of context before the first non-silent sample.
    const trim = Math.max(0,first-1600);
    state.from += trim/16000;
    state.worker.postMessage({type:'recognize',samples:samples.subarray(trim)},[samples.buffer]);
  }

  function register(job) {
    job.marks.forEach((m,i)=>{
      const group = t.groups[i];
      if (m.status !== 'found') return;
      if ((group.start !== null && !(group.auto && Math.abs(group.start-m.cue)<.01)) || !validMark(i,m.cue,null)) {
        m.status = 'check';
        return;
      }
      Object.assign(group,{start:m.cue,end:null,auto:true});
    });
    for (const [i,m] of job.marks.entries()) {
      if (m.status !== 'found') continue;
      if (i===22) t.groups[i].end = job.duration;
      m.end = t.groups[i].end ?? t.groups[i+1]?.start ?? null;
    }
  }
  function startOf(i) {
    const g = t.groups[i], m = t.ai?.full?.marks[i];
    if (g.auto && data.startAt==='talk' && m?.talk > g.start &&
      m.talk < (g.end ?? t.groups[i+1]?.start ?? Infinity)) return m.talk;
    return g.start;
  }
  $('startAt').onchange = e => { data.startAt=e.target.value; save(); };
  function report() {
    const marks = t?.ai?.full?.marks;
    if (!marks) return;
    marks.forEach((m,i)=>{
      if (m.status==='found') m.end = t.groups[i].end ?? t.groups[i+1]?.start ?? null;
    });
    const total = status=>marks.filter(m=>m.status===status).length;
    $('report').innerHTML = '<details><summary>23개 지문 · 자동 등록 '+total('found')+' · 확인 필요 '+total('check')+' · 인식 실패 '+total('missing')+'</summary><div class="markList">'+
      marks.map((m,i)=>'<div class="row"><span>'+label(i)+' · '+(m.status==='missing'?'인식 실패':m.status==='check'?'확인 필요':'등록')+
        (m.cue===null?'':'<br>안내 '+time(m.cue)+' · 대화 '+time(m.talk)+' · 종료 '+time(m.end))+'</span>'+
        (m.cue!==null?'<button data-hear="'+i+'">듣기</button>':'')+
        (m.status==='check'?'<button data-accept="'+i+'">AI 위치 적용</button>':'')+'</div>').join('')+'</div></details>';
  }
  $('report').onclick = e => {
    const {hear,accept}=e.target.dataset;
    if (hear!==undefined) {
      setMode('exam');
      seek(t.ai.full.marks[+hear].cue);
      audio.play().catch(()=>say('재생 버튼을 눌러주세요.'));
    }
    if (accept===undefined) return;
    const i=+accept, m=t.ai.full.marks[i], g=t.groups[i];
    if (!validMark(i,m.cue,g.end)) return say('인접한 북마크와 종료 시간을 먼저 조정하세요.');
    if (!confirm(label(i)+'의 시작을 '+time(m.cue,true)+'로 변경할까요?')) return;
    g.start=m.cue;
    g.auto=true;
    m.status='found';
    m.end=g.end??t.groups[i+1]?.start??null;
    save();
    draw();
    report();
  };


  function endFocus() {
    clearTimeout(restTimer);
    focus = null;
    $('stopLines').hidden = true;
  }
  function playLine() {
    const line = focus.list[focus.index];
    focus.waiting = false;
    seek(line.start);
    audio.play().catch(()=>{endFocus();say('재생 버튼을 다시 눌러주세요.');});
  }
  function begin(list, repeats) {
    if (!list.length) return say('재생할 문장이 없습니다.');
    resetRepeat();
    focus = {list,index:0,repeats,played:0};
    $('stopLines').hidden = false;
    playLine();
  }
  function lineBoundary() {
    if (!focus) return false;
    if (focus.waiting || audio.currentTime < focus.list[focus.index].end-.005) return true;
    audio.pause();
    focus.played++;
    if (focus.repeats && focus.played>=focus.repeats) {
      focus.index++;
      focus.played=0;
    }
    if (focus.index>=focus.list.length) { endFocus(); return true; }
    focus.waiting = true;
    restTimer = setTimeout(playLine,+$('rest').value*1000);
    return true;
  }
  function resumeLine() {
    if (!focus) return false;
    if (focus.waiting) { endFocus(); return true; }
    audio.play().catch(endFocus);
    return true;
  }
  $('stopLines').onclick = () => { endFocus(); audio.pause(); };
  $('starPlay').onclick = () => {
    $('section').value='stars';
    renderLines();
    begin(chosen().lines.filter(l=>l.star),+$('reps').value);
  };
  $('scriptOpen').onclick = () => {
    $('scriptPanel').hidden = !$('scriptPanel').hidden;
    if ($('scriptPanel').hidden) endFocus();
    $('section').value = bounds(chapter)?'chapter':'all';
    renderLines();
  };
  $('scriptClose').onclick = () => { $('scriptPanel').hidden=true; endFocus(); };
  $('section').onchange = renderLines;
  $('fontSize').onchange = () => $('sentences').style.setProperty('--size',$('fontSize').value);
  function renderLines() {
    if ($('scriptPanel').hidden || !chosen()) return;
    const range = bounds(chapter);
    const section = $('section').value;
    const lines = chosen().lines;
    displayed = [];
    highlighted = null;
    $('sentences').innerHTML = lines.map((line,i)=>{
      if (section==='stars' && !line.star) return '';
      if (section==='chapter' && (!range || line.start<t.groups[chapter].start || line.start>=range[1])) return '';
      displayed.push(line);
      return '<div class="line" data-line="'+i+'"><small>'+time(line.start,true)+' – '+time(line.end,true)+'</small>'+
        '<button class="words" lang="en" data-action="play">'+esc(line.text)+'</button>'+
        '<div class="actions"><button aria-label="즐겨찾기" aria-pressed="'+!!line.star+'" data-action="star">'+(line.star?'★':'☆')+'</button>'+
        '<button data-action="repeat">반복</button><button data-action="edit">수정</button><button data-action="memo">메모</button>'+
        '<button data-action="done" aria-pressed="'+!!line.done+'">'+(line.done?'✓ 완료':'복습 완료')+'</button></div>'+
        (line.memo?'<p>'+esc(line.memo)+'</p>':'')+'</div>';
    }).join('') || '<p>이 범위에 표시할 문장이 없습니다. 전체 음원을 선택해 보세요.</p>';
    highlight();
  }
  function highlight() {
    if ($('scriptPanel').hidden || !displayed) return;
    const i = displayed.findIndex(l=>l.start<=audio.currentTime && audio.currentTime<l.end);
    const row = $('sentences').children[i];
    if (highlighted===row) return;
    highlighted?.classList.remove('current');
    highlighted=row;
    if (!row) return;
    row.classList.add('current');
    if ($('follow').checked) {
      const box=$('sentences');
      box.scrollTop += row.getBoundingClientRect().top-box.getBoundingClientRect().top-12;
    }
  }
  $('sentences').onclick = e => {
    const action=e.target.dataset.action;
    if (!action) return;
    const line=chosen().lines[+e.target.closest('.line').dataset.line];
    if (action==='play' || action==='repeat') return begin([line],action==='play'?1:+$('reps').value);
    if (action==='star' || action==='done') line[action]=!line[action];
    if (action==='edit') {
      const text=prompt('인식 문장 수정',line.text)?.trim();
      if (text) {line.text=text;line.edited=true;}
    }
    if (action==='memo') line.memo=prompt('문장 메모',line.memo||'')??line.memo;
    save();
    renderLines();
  };
  function validateTest(x) {
    if (!x.ai) return;
    const validTime = n=>Number.isFinite(n) && n>=0;
    if (!/^blocks1-[a-f0-9]{64}$/.test(x.ai.hash)) throw Error();
    for (const key of ['full','trial','pending']) {
      const job=x.ai[key];
      if (!job) continue;
      if (!['full','trial'].includes(job.kind) || (key!=='pending' && job.kind!==key) ||
        !Object.hasOwn(models,job.model) || ![job.start,job.cursor,job.stop,job.duration,job.seconds].every(validTime) ||
        !(job.start<=job.cursor && job.cursor<=job.stop && job.stop<=job.duration && job.stop>job.start) ||
        !Array.isArray(job.lines) || !Array.isArray(job.marks) ||
        (job.marks.length!==23 && !(key==='pending' && job.marks.length===0))) throw Error();
      for (const line of job.lines.concat(job.tail||[])) {
        if (typeof line.text!=='string'||!validTime(line.start)||!validTime(line.end)||line.end<=line.start||line.end>job.duration) throw Error();
      }
      for (const m of job.marks) {
        if (![m.cue,m.end,m.talk].every(v=>v===null||validTime(v)&&v<=job.duration) ||
            !['missing','found','check'].includes(m.status)) throw Error();
      }
    }
  }
  return {attach,detach,refresh,startOf,endFocus,highlight,lineBoundary,resumeLine,validateTest,report};
})();
