// Offline only. The workbench never includes this adapter in a desktop build.
;(function () {
  const blindCases=/* inline-blind */ []
  let marking = false
  const origin = 'https://shop.example.com'
  const shop = origin + '/products?store=12#all'
  const products = [
    ['CB-201', '编织快充线', '24', '49.00', '↯'],
    ['CH-065', '双口旅行充电器', '6', '129.00', '▦'],
    ['PO-110', '便携收纳袋', '15', '39.90', '◫'],
  ]
  const items = (key) => products.map(([id]) => key + '-' + id)
  const pattern = '^https://shop[.]example[.]com/products(?:[?#].*)?$'
  let serial = 0
  const nextId = () => String(++serial)
  const listeners = new Set()
  const emit = (type, payload = {}) =>
    listeners.forEach((cb) => cb({ type, payload: structuredClone(payload) }))
  let url = shop,
    space = 'browse',
    selecting = false,
    frozen,
    highlight = [],
    masked,
    currentId = 'edit-CB-201'
  let envId = 'main'
  const environments = [{ id: 'main', name: '演示环境' }]
  const bookmarks = [{id:'starter-bilibili',name:'B 站 · 科普视频',url:'https://www.bilibili.com/video/BV1VKVK66E8K/',createdAt:new Date().toISOString()}]
  const recentPages = new Map()
  const fixtures = [
    {
      id: 'invoice',
      name: '锁定指定商品的编辑入口',
      group: '单个目标',
      description: '调整行顺序后仍匹配稳定的商品编号。',
      expected: ['edit-CB-201'],
    },
    {
      id: 'all',
      name: '覆盖所有行的删除按钮',
      group: '批量匹配',
      description: '新增商品后，删除按钮仍会纳入屏蔽。',
      expected: items('remove'),
    },
    {
      id: 'stock',
      name: '仅匹配库存低于 10 的商品',
      group: '条件匹配',
      description: '检查行内库存数值及不等式。',
      expected: ['edit-CH-065'],
    },
  ]
  const identify = (key) => (key.startsWith('remove') ? '删除' : '编辑')
  function fp(key, all = false) {
    return {
      schemaVersion: 1,
      enginePolicy: 'dom-v1',
      mode: all ? 'many' : 'specific',
      intent:
        '屏蔽' +
        (all ? '所有商品' : key.slice(key.indexOf('-') + 1)) +
        '的' +
        identify(key) +
        '按钮',
      scope: { origin, pathPrefix: '/products', roots: [] },
      target: {
        cardinality: all ? 'many' : 'one',
        css: [all ? '.' + key.split('-')[0] : '[data-key="' + key + '"]'],
        must: [{ kind: 'visible', equals: true }],
        signals: [],
        exclude: [],
      },
      verify: { coverage: 'target', ready: 'documentReady', empty: 'reject' },
    }
  }
  const appearance = { kind: 'page', reason: '商品列表加载后，操作按钮随商品行显示。' }
  function candidates(key) {
    return [
      { name: '指定商品', fingerprint: fp(key), count: 1 },
      { name: '每行一个', fingerprint: fp(key, true), count: products.length },
    ]
  }
  function illustration(key, compact, old) {
    const canvas = document.createElement('canvas')
    canvas.width = compact ? 290 : 760
    canvas.height = compact ? 78 : 304
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f1f7f4'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#163c32'
    ctx.font = 'bold 20px sans-serif'
    if (!compact) ctx.fillText('北岸商店   /   商品管理', 25, 42)
    let i = 0
    for (const [id, name, stock] of products) {
      if (compact && key && !key.includes(id)) continue
      const y = compact ? 9 : 66 + 74 * i++
      ctx.fillStyle = 'white'
      ctx.fillRect(12, y, canvas.width - 24, 56)
      ctx.fillStyle = '#193c32'
      ctx.font = '15px sans-serif'
      ctx.fillText(
        compact ? id : name + '       ' + id + '                         库存 ' + stock,
        25,
        y + 34,
      )
      const w = canvas.width
      ctx.fillText('编辑', w - 158, y + 34)
      ctx.fillText(old ? '移除' : '删除', w - 78, y + 34)
      if (key?.includes(id)) {
        ctx.strokeStyle = '#275be6'
        ctx.lineWidth = 2
        ctx.strokeRect(w - (key.startsWith('remove') ? 91 : 171), y + 9, 55, 38)
      }
    }
    return canvas.toDataURL()
  }
  function makeSnapshot(expected, old = false) {
    return {
      url,
      html: '<main>离线商品演示</main>',
      expected,
      viewport: illustration(expected[0], false, old),
      crop: illustration(expected[0], true, old),
      old,
    }
  }
  const original = fp('remove-CB-201', true)
  original.target.css = ['.remove-old']
  const baseline = { snapshot: makeSnapshot(items('remove'), true), fingerprint: original }
  const repaired = fp('remove-CB-201', true)
  const policies = [{ id: 'p', name: '商品管理', envId, enabled: true }]
  const rules = [{ id: 'rule', policyId: 'p', name: '商品列表', pattern }]
  const targets = [
    {
      ...baseline,
      id: 't',
      ruleId: 'rule',
      enabled: true,
      name: '屏蔽所有商品的删除按钮',
      mask: 'overlay',
      appearance,
      revision: 1,
      url,
      health: 20,
      hits: 14,
      visits: 23,
      lastHitAt: '2026-12-10T08:40:00Z',
    },
  ]
  const todos = [{ id: 'todo', targetId: 't', reason: '连续 3 次未找到删除按钮' }]
  const cases = [
    {
      id: 'sample',
      name: '编织快充线的编辑入口',
      envId,
      source: 'snapshot',
      fingerprint: fp('edit-CB-201'),
      snapshot: makeSnapshot(['edit-CB-201']),
    },
  ]
  const fakeResults = fixtures.map((item, i) => ({
    id: item.id,
    name: item.name,
    expected: item.expected,
    actual: i ? item.expected : [],
    passed: !!i,
    sdkVersion: '示例 A',
    durationMs: 1 + i,
    source: 'local',
    decision: i ? 'matched' : 'mismatch',
  }))
  const reports = [
    {
      id: 'base',
      createdAt: '2026-12-11T08:40:00Z',
      envId,
      sdkVersion: '示例 A',
      results: fakeResults,
    },
  ]
  const state = { policies, rules, targets, todos, cases, reports, environments }
  function listing() {
    const ps = policies.filter((item) => item.envId === envId)
    const rs = rules.filter((item) => ps.some((p) => p.id === item.policyId))
    const ts = targets.filter((item) => rs.some((r) => r.id === item.ruleId))
    return {
      policies: ps,
      rules: rs,
      targets: ts,
      todos: todos.filter((item) => ts.some((t) => t.id === item.targetId)),
      cases: cases.filter((item) => item.envId === envId),
    }
  }
  function remove(list, id) {
    const i = list.findIndex((item) => item.id === id)
    if (i !== -1) list.splice(i, 1)
    if (list === policies)
      for (const r of rules.filter((r) => r.policyId === id)) remove(rules, r.id)
    if (list === rules)
      for (const t of targets.filter((t) => t.ruleId === id)) remove(targets, t.id)
    if (list === targets)
      for (const t of todos.filter((t) => t.targetId === id)) remove(todos, t.id)
  }
  function analyze(body) {
    const repair = body.operation !== 'capture'
    const changed = body.fingerprint?.target.css[0] === '.remove-old'
    const plural = /所有|每行|全部|批量/.test(body.intent)
    const candidate = plural ? body.candidates?.findIndex((c) => c.fingerprint.mode === 'many') : -1
    return {
      intent: body.intent,
      source: 'fixture',
      mode: plural ? 'many' : body.fingerprint?.mode || 'specific',
      confidence: repair ? 91 : 88,
      candidateIndex: Math.max(candidate ?? 0, 0),
      appearance,
      pattern,
      css: changed ? '.remove' : undefined,
      reason: changed
        ? '商品列表将“移除”改为“删除”，操作列位置及商品编号保持一致。建议按行匹配新的删除入口。'
        : '已根据当前商品行及操作标签推荐范围，请核对高亮。',
      risks: ['这是离线示例，未调用大模型。'],
    }
  }
  function saveBatch(body){
    let policy=policies.find(p=>p.id===body.policyId)
    if(!policy){
      policy={id:nextId(),envId,name:body.policyName,enabled:false}
      policies.unshift(policy)
    }
    let rule=rules.find(r=>r.id===body.ruleId)
    if(rule && body.scope==='all')rule.pattern=body.pattern
    if(!rule||rule.pattern!==body.pattern){
      rule={id:nextId(),policyId:policy.id,pattern:body.pattern,name:body.ruleName}
      rules.unshift(rule)
    }
    const saved=body.targets.map(data=>{
      const existing=targets.find(t=>t.id===data.id)
      if(existing)return Object.assign(existing,data,{ruleId:rule.id,revision:existing.revision+1})
      const target={...data,id:nextId(),ruleId:rule.id,revision:1,enabled:true,hits:0,visits:0}
      targets.unshift(target)
      return target
    })
    return {policy,rule,targets:saved}
  }
  function service({ path, method, body }) {
    const parsed = new URL(path, 'https://prototype.invalid')
    const [, resource, id, action] = parsed.pathname.split('/')
    if (resource === 'studio') {
      envId = parsed.searchParams.get('envId')
      return listing()
    }
    if (resource === 'capabilities') return { mode: 'fixture' }
    if (resource === 'bookmarks') {
      if (method === 'GET') {
        const q = (parsed.searchParams.get('q') || '').trim().toLowerCase()
        const rows = bookmarks.filter((item) => (item.name + ' ' + item.url).toLowerCase().includes(q))
        if (parsed.searchParams.get('sort') === 'name') rows.sort((a,b) => a.name.localeCompare(b.name,'zh-CN'))
        const size = Number(parsed.searchParams.get('size') || 8)
        const page = Math.min(Number(parsed.searchParams.get('page') || 1), Math.max(1,Math.ceil(rows.length / size)))
        return {items:rows.slice((page - 1)*size,page*size),total:rows.length,size,page}
      }
      const duplicate = bookmarks.find((item) => item.url === body?.url && item.id !== id)
      if (method === 'POST') {
        if (duplicate) return duplicate
        const added = {...body,id:nextId(),createdAt:new Date().toISOString()}
        bookmarks.unshift(added)
        return added
      }
      if (method === 'DELETE') {
        remove(bookmarks,id)
        return {ok:true}
      }
      if (duplicate) throw Error('这个网址已经收藏')
      return Object.assign(bookmarks.find((item) => item.id === id),body)
    }
    if (resource === 'analyze') return analyze(body)
    if(resource==='captures')return saveBatch(body)
    if(resource==='cases' && method==='POST')body={...body,source:'snapshot'}
    const list = state[resource]
    const item = list?.find((r) => r.id === id)
    if (method === 'GET')
      return id ? item : resource === 'reports' ? reports.filter((r) => r.envId === envId) : list
    if (method === 'DELETE') {
      remove(list, id)
      return { id }
    }
    if(resource==='cases' && method==='PATCH')return Object.assign(item,{snapshot:{...item.snapshot,expected:body.expected}})
    if (method === 'PATCH') return Object.assign(item, body)
    if (action === 'sample') {
      const sample = {
        envId,
        id: nextId(),
        source: 'snapshot',
        name: item.name,
        snapshot: item.snapshot,
        fingerprint: item.fingerprint,
      }
      cases.unshift(sample)
      return sample
    }
    if (action === 'repair' || action === 'recapture') {
      if (action === 'repair')
        cases.unshift({
          id: nextId(),
          envId,
          source: 'healing',
          name: item.name,
          ...body,
          before: { snapshot: item.snapshot, fingerprint: item.fingerprint },
        })
      for (const todo of todos.filter((t) => t.targetId === id)) remove(todos, todo.id)
      return Object.assign(item, body, {
        health: null,
        visits: 0,
        hits: 0,
        revision: item.revision + 1,
      })
    }
    const created = {
      id: nextId(),
      enabled: false,
      revision: 1,
      hits: 0,
      visits: 0,
      createdAt: new Date().toISOString(),
      ...body,
    }
    list.unshift(created)
    return created
  }
  const tree = () => document.querySelector('.case-marker .demo-site') || document.querySelector('.demo-site')
  function matches(fingerprint) {
    const site = tree()
    if (!site) return []
    let nodes = [...site.querySelectorAll(fingerprint.target.css[0])].filter((e) => e.dataset.key)
    if (fingerprint.mode === 'position')
      nodes = nodes.slice(fingerprint.position - 1, fingerprint.position)
    const c = fingerprint.condition
    if (fingerprint.mode === 'condition' && c)
      nodes = nodes.filter((button) => {
        const row = button.closest('tr')
        const field = c.css === ':scope' ? row : row.querySelector(c.css)
        const a = c.attribute ? field?.getAttribute(c.attribute) : field?.textContent.trim()
        if (a == null) return false
        const b = c.value
        return {
          contains: a.includes(b),
          equals: a === b,
          lt: +a < +b,
          lte: +a <= +b,
          gt: +a > +b,
          gte: +a >= +b,
        }[c.op]
      })
    return nodes.map((e) => e.dataset.key)
  }
  function decorate() {
    const site = tree()
    if (!site) return
    const ids = []
    const blocked = new Map()
    const rank = { transparent: 1, blur: 2, overlay: 3 }
    if (space === 'browse' && !frozen)
      for (const target of listing().targets) {
        const rule = rules.find((r) => r.id === target.ruleId)
        if (
          !target.enabled ||
          !policies.find((p) => p.id === rule?.policyId)?.enabled ||
          !new RegExp(rule.pattern).test(url)
        )
          continue
        const keys = matches(target.fingerprint)
        if (keys.length) ids.push(target.id)
        for (const key of keys)
          if ((rank[blocked.get(key)] || 0) < rank[target.mask]) blocked.set(key, target.mask)
      }
    site.classList.toggle('selecting', selecting)
    for (const button of site.querySelectorAll('[data-key]')) {
      const key = button.dataset.key
      button.classList.toggle('highlight', (frozen?.expected || highlight).includes(key))
      const effect = masked && highlight.includes(key) ? masked : blocked.get(key)
      if (effect) button.dataset.protected = effect
      else delete button.dataset.protected
    }
    const tip = site.querySelector('.demo-tip')
    tip.textContent = frozen
      ? '冻结页面 · 示例高亮仅供核对。'
      : selecting
        ? '请点击商品行中的「编辑」或「删除」选择目标。'
        : '这是离线原型。可点选商品行内的编辑或删除按钮，也可从「自愈待办」体验修复流程。'
    emit('policy.status', { ids })
  }
  function mount() {
    const host = document.querySelector('.case-marker .viewport')||document.querySelector('.viewport')
    if (!host || host.querySelector('.demo-site')) return
    if(frozen?.html&&frozen?.archive){
      const sample=document.createElement('div')
      sample.className='blind-demo'
      if(host.querySelector('.blind-demo'))return
      const doc=new DOMParser().parseFromString(frozen.html,'text/html')
      sample.attachShadow({mode:'open'}).append(...doc.querySelectorAll('style'),...doc.body.childNodes)
      host.appendChild(sample)
      return
    }
    const site = document.createElement('section')
    site.className = 'demo-site'
    site.innerHTML =
      '<header><b>北岸商店</b><span>商品中心</span><i>演示店铺</i></header><article><div class="demo-kicker">PRODUCT CATALOG</div><h1>商品管理</h1><p>查看在售商品、库存及价格。</p><div class="cards"><div>在售商品<strong>3</strong></div><div>库存总量<strong>45</strong></div><div>库存不足<strong>1</strong></div></div><h3>全部商品</h3><div class="catalog"><table><thead><tr><th>商品名称</th><th>库存</th><th>售价</th><th>操作</th></tr></thead><tbody>' +
      products
        .map(
          ([id, name, count, price, symbol]) =>
            '<tr data-item="' +
            id +
            '"><td><span class="demo-swatch">' +
            symbol +
            '</span>' +
            name +
            '<small>' +
            id +
            '</small></td><td class="stock">' +
            count +
            '</td><td>¥' +
            price +
            '</td><td><button class="edit" data-key="edit-' +
            id +
            '">编辑</button><button class="remove" data-key="remove-' +
            id +
            '">' +
            (frozen?.old ? '移除' : '删除') +
            '</button></td></tr>',
        )
        .join('') +
      '</tbody></table></div><p class="demo-tip"></p></article>'
    host.appendChild(site)
    site.addEventListener('click', (event) => {
      const key = event.target.dataset.key
      if(!key)return
      if(frozen&&marking){
        frozen.expected=frozen.expected.includes(key)?frozen.expected.filter(k=>k!==key):[...frozen.expected,key]
        decorate()
        return
      }
      if (frozen) return
      if (event.target.dataset.protected) {
        emit('matcher.blocked')
        return
      }
      if (!selecting) {
        site.querySelector('.demo-tip').textContent =
          '已点击「' + identify(key) + '」。示例不会修改商品数据。'
        return
      }
      currentId = key
      const fingerprint = fp(key)
      selecting = false
      decorate()
      emit('capture.picked', {
        intent: fingerprint.intent,
        fingerprint,
        appearance,
        candidates: candidates(key),
      })
    })
    decorate()
  }
  new MutationObserver(mount).observe(document.getElementById('root'), {
    childList: true,
    subtree: true,
  })
  function demoAdvice({intent,draft}){
    const result={source:'fixture',unresolved:[],picks:[],reason:'这是离线示例，请检查高亮和生效范围。'}
    const mask=/模糊/.test(intent)?'blur':/透明/.test(intent)?'transparent':/遮罩/.test(intent)?'overlay':undefined
    const nextPattern=/所有.*页|全部.*页|网址/.test(intent)?pattern:undefined
    if(draft&&(mask||nextPattern)&&!/加上|新增|再加/.test(intent))return {...result,status:'update',action:'update',mask,pattern:nextPattern}
    const names=['编辑','删除'].filter(name=>intent.includes(name))
    if(!names.length&&draft&&/每行|整列|全部|所有/.test(intent))names.push(identify(currentId))
    if(!names.length)return {...result,status:'absent',reason:'当前示例没有找到对应按钮，可以试试「屏蔽所有编辑按钮」。'}
    const all=/每行|所有|全部|整列/.test(intent)
    for(const name of names){
      const key=(name==='编辑'?'edit':'remove')+'-'+(products.find(p=>intent.includes(p[0]))||products[0])[0]
      currentId=key
      const fingerprint=fp(key,all)
      result.picks.push({name:fingerprint.intent,fingerprint,intent:fingerprint.intent,appearance,candidates:all?candidates(key).reverse():candidates(key)})
    }
    return {...result,status:'found',action:/新增|再加|加上/.test(intent)?'append':'replace',mask,pattern:nextPattern}
  }
  function demoScore(id){
    const spec=blindCases.find(s=>s.id===id)
    const {status,groups,pattern,reason}=spec.archive
    const keys=groups.flatMap(g=>g.ids)
    const fingerprints=spec.separate?keys.length:spec.combine?1:spec.expected.length
    const urls=(spec.urlTests||[]).map(([url,expected])=>({url,expected,actual:new RegExp(pattern).test(url)}))
    return {id,status,expectedStatus:spec.status,groups,pattern,reason:'离线原型 · 仅演示结果。'+reason,actual:keys,expected:keys,
      targetOK:true,groupOK:true,urlOK:urls.every(t=>t.expected===t.actual),fingerprintOK:keys.length?true:null,
      missing:[],extra:[],unresolved:[],expectedGroups:fingerprints,fingerprints,durationMs:0,source:'fixture',urls}
  }
  const calls=[]
  function demoCall(operation, result) {
    const id='demo-'+nextId()
    calls.unshift({id,operation,startedAt:new Date().toISOString(),status:'ok',durationMs:0,
      modelCall:{mode:'fixture',provider:'',model:'',attempted:false,elapsedMs:0}})
    calls.splice(100)
    return {...result,traceId:id}
  }
  async function request(method, args) {
    if(method==='view.resume')return
    if(method==='view.recent')return recentPages.get(args.envId)
    if(method==='view.environment')return
    if(method==='account.current')return {id:'demo',name:'演示用户'}
    if(method==='account.logout')return
    if(method==='account.login')return {id:'demo',name:args.name}
    if(method==='ai.logs')return structuredClone({records:calls})
    if(method==='ai.clear'){calls.length=0;return}
    if(method==='ai.review'){
      const row=calls.find(c=>c.id===args.id)
      if(row)row.review={verdict:args.verdict,reason:args.reason}
      return
    }
    if(method==='capture.assist')return demoCall('configure',demoAdvice(args))
    if(method==='testing.blindList')return blindCases
    if(method==='testing.blind')return args.live?demoCall('blind',demoScore(args.id)):demoScore(args.id)
    if(method==='snapshot.marked')return frozen?.expected||[]
    if(method==='snapshot.show')marking=!!args.mark
    if(method==='snapshot.hide')marking=false
    if(method==='testing.show'&&args.source==='blind'){
      frozen=blindCases.find(s=>s.id===args.id)
      return
    }
    if(method==='matcher.previewGroup'){
      const results=await Promise.all(args.fingerprints.map(fingerprint=>request('matcher.preview',{fingerprint})))
      highlight=results.flatMap(r=>r.items)
      decorate()
      return {results}
    }
    if (method === 'api') {
      if (args.path.startsWith('/bookmarks/matches/')) {
        const hash = args.path.split('/').at(-1)
        for (const item of bookmarks) {
          const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(item.url))
          if (Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')===hash) return {bookmark:{...item}}
        }
        return {bookmark:null}
      }
      const result = service(args)
      if(args.path==='/analyze')return demoCall(args.body.operation,result)
      if (args.method !== 'GET') decorate()
      return structuredClone(result)
    }
    if (method === 'view.navigate') {
      url = args.url.startsWith('http://127.0.0.1:4173/') ? shop : args.url
      const title = '离线示例页面'
      if (space === 'browse') recentPages.set(args.envId,{url:args.url,title})
      emit('view.changed', { url, bookmarkUrl:args.url, loading: false, title })
    }
    if (method === 'workspace.set') {
      space = args.workspace
      selecting = false
      frozen = null
      emit('view.changed', { url, loading: false })
    }
    if (method === 'capture.pick') selecting = true
    if (method === 'capture.cancel') {
      selecting = false
      emit('capture.cancelled')
    }
    if (method === 'capture.snapshot') return makeSnapshot(args.fingerprint?matches(args.fingerprint):[])
    if (method === 'matcher.propose') {
      const fixed = args.fingerprint.target.css[0] === '.remove-old' ? repaired : args.fingerprint
      return { candidates: [{ name: '示例修复方案', fingerprint: fixed }] }
    }
    if (method === 'matcher.preview') {
      highlight = matches(args.fingerprint)
      decorate()
      return {
        documentEpoch: url,
        contextRevision: 1,
        decision: highlight.length ? 'matched' : 'mismatch',
        count: highlight.length,
        items: highlight,
        source: 'direct',
        sdkVersion: '示例 B',
      }
    }
    if (method === 'matcher.block') masked = args.enabled ? (args.mode ?? 'overlay') : null
    if (method === 'matcher.clear') {
      highlight = []
      masked = null
    }
    if (method === 'testing.list') return fixtures
    if (method === 'testing.show' || method === 'snapshot.show')
      frozen =
        (args.snapshot&&structuredClone(args.snapshot)) ||
        cases.find((c) => c.id === args.id)?.snapshot ||
        fixtures.find((f) => f.id === args.id)
    if (method === 'testing.hide' || method === 'snapshot.hide') frozen = null
    if (method === 'testing.run' || method === 'testing.ai') {
      const item = fixtures.find((t) => t.id === args.id) || cases.find((t) => t.id === args.id)
      if(item.snapshot&&!item.fingerprint)throw Error('这个样本没有指纹，暂时不能验证。')
      const expected = item.snapshot?.expected || item.expected
      return {
        id: item.id,
        passed: true,
        source: 'direct',
        sdkVersion: '示例 B',
        decision: 'matched',
        expected,
        actual: expected,
        durationMs: 2.4,
        details: { note: '固定演示结果，实际 SDK 数据请在桌面应用中查看' },
        analysis:
          method === 'testing.ai'
            ? analyze({
                operation: 'test',
                intent: item.fingerprint.intent,
                fingerprint: item.before.fingerprint,
              })
            : undefined,
      }
    }
    decorate()
  }
  window.reAnchor = {
    request,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
})()
