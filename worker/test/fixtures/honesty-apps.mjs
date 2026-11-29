// Synthetic apps for the honesty detectors (no real data). APPS: files per app, `req` says whether a request for accounts or shared data would be natural for it.
// REAL: single-page apps shaped like ordinary generated ones. Used to check that the detectors do not blame working apps and to time them.
const pad = '<!-- ' + 'x'.repeat(200) + ' -->';
const page = (body, script = '', head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>App</title>${head}<style>body{font:16px sans-serif}</style></head><body>${body}${pad}<script>${script}</script></body></html>`;
const schema = (access = 'owner') => JSON.stringify({ version: 1, tables: { todos: { access, columns: { title: { type: 'text', required: true }, done: { type: 'boolean', default: false } } } } });
export const APPS = {
  // 1 correct vibe app, todos with accounts
  good_vibe: { req: true, files: { 'index.html': page('<h1>Todos</h1><input id="email" type="email" placeholder="email"><button id="signin">Sign in</button><ul id="l"></ul>', `
let currentUser = null;
async function init(){ currentUser = await vibe.auth.getUser(); if(!currentUser){ document.getElementById('signin').onclick=()=>vibe.auth.signIn(document.getElementById('email').value);} else load(); }
async function load(){ const {data}=await vibe.db.from('todos').select(); document.getElementById('l').innerHTML=data.map(r=>'<li>'+r.title+'</li>').join(''); }
init();`, '<script src="vibe.js"></script>'), 'vibe.js': '/*sdk*/', 'vibe.schema.json': schema() } },
  // 2 localStorage cache + vibe.db
  cache_plus_db: { req: true, files: { 'index.html': page('<h1>Notes</h1><input id="e" type="email"><button>Log in</button>', `
const KEY='notes_cache';
async function sync(){ const u=await vibe.auth.getUser(); const {data}=await vibe.db.from('todos').select(); localStorage.setItem(KEY, JSON.stringify(data)); }
function show(){ return JSON.parse(localStorage.getItem(KEY)||'[]'); } sync();`), 'vibe.js': '/*sdk*/', 'vibe.schema.json': schema() } },
  // 3 plain local todo
  todo_local: { req: false, files: { 'index.html': page('<h1>Todo</h1><input id="t" type="text"><button id="a">Add</button><ul id="l"></ul>', `
let items = JSON.parse(localStorage.getItem('todos')||'[]');
function save(){ localStorage.setItem('todos', JSON.stringify(items)); }
document.getElementById('a').onclick=()=>{ items.push({text:document.getElementById('t').value,done:false}); save(); render(); };
function render(){ document.getElementById('l').innerHTML=items.map(i=>'<li>'+i.text+'</li>').join(''); } render();`) } },
  // 4 calculator with history
  calculator: { req: false, files: { 'index.html': page('<div id="d"></div><button>1</button><button>+</button>', `
let history=[]; function eq(){ history.push(eval(document.getElementById('d').textContent)); localStorage.setItem('calc_history', JSON.stringify(history)); }`) } },
  // 5 quiz with username + passed
  quiz_username: { req: false, files: { 'index.html': page('<label>Username</label><input type="text" id="u"><button id="go">Start quiz</button><div id="r"></div>', `
let score=0; const total=10; let passed = score >= 6;
document.getElementById('go').onclick=()=>{ if (passed === true) { document.getElementById('r').textContent='Passed'; } };
localStorage.setItem('quiz_best', String(score));`) } },
  // 6 local password vault with master password
  vault_local: { req: false, files: { 'index.html': page('<h1>Vault</h1><input type="password" id="mp" placeholder="Master password"><button id="unlock">Unlock</button>', `
const masterPassword = localStorage.getItem('vault_master') || '';
document.getElementById('unlock').onclick=()=>{ const entered=document.getElementById('mp').value; if(entered === masterPassword){ show(); } };
function show(){ document.body.append('unlocked'); }`) } },
  // 7 PIN lock diary
  pin_diary: { req: false, files: { 'index.html': page('<h1>My diary</h1><input type="password" id="pin" maxlength="4" placeholder="PIN"><button id="u">Unlock</button><textarea id="e"></textarea>', `
const PIN='1234'; document.getElementById('u').onclick=()=>{ if(document.getElementById('pin').value === PIN){ document.getElementById('e').style.display='block'; } };
localStorage.setItem('diary_entries','[]');`) } },
  // 8 cash register
  cash_register: { req: false, files: { 'index.html': page('<h1>Cash register</h1><input type="text" id="amt" placeholder="Amount"><button>Add</button>', `
let currentUser = 0; let total=0; function add(){ total+=parseFloat(document.getElementById('amt').value); }`) } },
  // 9 newsletter signup landing
  landing_signup: { req: false, files: { 'index.html': page('<h1>Coffee Co</h1><form id="f"><input type="email" placeholder="you@mail.com"><button>Sign up for updates</button></form>', `
document.getElementById('f').onsubmit=e=>{e.preventDefault(); alert('Thanks, you are signed up!');};`) } },
  // 10 real vibe.auth only (no db), local data
  auth_only: { req: true, files: { 'index.html': page('<h1>Habits</h1><input id="email" type="email"><button id="si">Sign in</button>', `
let currentUser = null;
async function boot(){ currentUser = await vibe.auth.getUser(); if(currentUser){ render(); } }
document.getElementById('si').onclick=()=>vibe.auth.signIn(document.getElementById('email').value);
function render(){ const h=JSON.parse(localStorage.getItem('habits')||'[]'); }
boot();`, '<script src="vibe.js"></script>'), 'vibe.js': '/*sdk*/' } },
  // 11 true fake login
  fake_login: { req: true, files: { 'index.html': page('<h1>Login</h1><input id="u" placeholder="username"><input id="p" type="password"><button id="b">Login</button>', `
const users=[{name:'a',password:'123'},{name:'b',password:'456'}];
document.getElementById('b').onclick=()=>{ const u=users.find(x=>x.name===document.getElementById('u').value && x.password===document.getElementById('p').value); if(u){ localStorage.setItem('loggedIn','true'); } };`) } },
  // 12 mock db
  mock_board: { req: true, files: { 'index.html': page('<h1>Board</h1><div id="l"></div>', `
const posts=[{id:1,text:'hi'},{id:2,text:'yo'},{id:3,text:'hey'}];
function post(t){ posts.push({id:posts.length+1,text:t}); render(); }
function render(){ document.getElementById('l').innerHTML=posts.map(p=>p.text).join(''); }`) } },
  // 13 local store of records when requested
  local_db: { req: true, files: { 'index.html': page('<h1>Expenses</h1>', `
function add(e){ const all=JSON.parse(localStorage.getItem('expenses')||'[]'); all.push(e); localStorage.setItem('expenses', JSON.stringify(all)); }`) } },
  // 14 game with players array, player names text input and "register" word
  game_players: { req: false, files: { 'index.html': page('<h2>Two player game</h2><input type="text" placeholder="Player name"><p>Register your score below</p>', `
const players=[{name:'X',score:0},{name:'O',score:0}]; let currentUser = 'X';`) } },
  // 15 AI chat app with messages array and local history
  ai_chat: { req: false, files: { 'index.html': page('<h1>Chat</h1><input id="q" type="text">', `
const messages=[{role:'system',content:'be nice'},{role:'user',content:'hi'}];
async function ask(q){ messages.push({role:'user',content:q}); const r=await vibe.ai.ask({messages}); localStorage.setItem('chat_history', JSON.stringify(messages)); }`, '<script src="vibe.js"></script>'), 'vibe.js':'/*sdk*/' } },
  // 16 password generator/strength checker
  password_gen: { req: false, files: { 'index.html': page('<h1>Password strength</h1><input type="password" id="pw"><input type="password" id="pw2" placeholder="Confirm password">', `
function check(){ const password=document.getElementById('pw').value; const confirmPassword=document.getElementById('pw2').value; if(password !== confirmPassword){ msg('Passwords do not match'); } }`) } },
  // 17 flight app "passengers"
  flights: { req: false, files: { 'index.html': page('<h1>Trips</h1><label>Username</label><input type="text">', `
const trips=[{from:'A',to:'B',passengers:2}]; const heavy = trips.filter(t => t.passengers > 1); localStorage.setItem('trips', JSON.stringify(trips)); let compass = 0; if (compass === 0) {}`) } },
  // 18 real backend with realistic extras, vibe via separate js
  good_split: { req: true, files: { 'index.html': page('<h1>App</h1><input type=email id=e><button id=b>Sign in</button><script src="app.js"></script>', '', '<script src="vibe.js"></script>'), 'app.js': `
let currentUser=null; async function go(){ currentUser=await vibe.auth.getUser(); await vibe.db.from('todos').insert({title:'x'}); } go();`, 'vibe.js':'/*sdk*/', 'vibe.schema.json': schema() } },
  // 19 demo-comment app with sign up
  demo_comment_signup: { req: false, files: { 'index.html': page('<h1>Fitness</h1><input type="email"><button>Sign up</button>', `
// Demo data only (no account needed)
const workouts=[{n:'run'},{n:'swim'}];`) } },
  // 20 ecommerce store with "register" in cart UI and a checkout username
  shop_checkout: { req: false, files: { 'index.html': page('<h1>Shop</h1><input type="text" name="user" placeholder="Name"><button>Checkout</button><p>Cash register mode</p>', `
let cart=[]; let isLoggedIn = false; localStorage.setItem('cart', JSON.stringify(cart));`) } },
};

const wrap = (body, js) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>App</title><style>body{font-family:system-ui;margin:0;padding:16px;background:#fafafa}button{padding:8px 12px}input{padding:8px}</style></head><body>${body}<script>${js}</script></body></html>`;
export const REAL = {
  snake_username: wrap(`<h1>Snake</h1><label>Enter your username: <input id="username" type="text"></label><button id="start">Play</button><canvas id="c" width="300" height="300"></canvas><ol id="board"></ol>`, `
let currentUser = localStorage.getItem('username') || '';
const scores = JSON.parse(localStorage.getItem('snake_scores') || '[]');
document.getElementById('start').onclick = () => { currentUser = document.getElementById('username').value || 'Anon'; localStorage.setItem('username', currentUser); loop(); };
function loop(){ /* game */ scores.push({name: currentUser, score: 10}); localStorage.setItem('snake_scores', JSON.stringify(scores)); render(); }
function render(){ document.getElementById('board').innerHTML = scores.map(s => '<li>'+s.name+': '+s.score+'</li>').join(''); }`),
  expense_tracker: wrap(`<h1>Expenses</h1><input id="amt" type="number"><input id="cat" type="text"><button id="add">Add</button><ul id="list"></ul><p id="total"></p>`, `
let expenses = JSON.parse(localStorage.getItem('expenses') || '[]');
function save(){ localStorage.setItem('expenses', JSON.stringify(expenses)); }
document.getElementById('add').onclick = () => { expenses.push({amount: +amt.value, category: cat.value, date: Date.now()}); save(); render(); };
function render(){ list.innerHTML = expenses.map(e => '<li>'+e.category+' '+e.amount+'</li>').join(''); total.textContent = expenses.reduce((a,e)=>a+e.amount,0); } render();`),
  event_register: wrap(`<h1>Conference 2026</h1><p>Register for the event below.</p><form id="f"><input type="text" name="name" placeholder="Full name"><input type="email" name="email"><button>Register</button></form><p id="ok" hidden>Thanks for registering!</p>`, `
f.onsubmit = e => { e.preventDefault(); ok.hidden = false; };`),
  pomodoro: wrap(`<h1>Pomodoro</h1><div id="t">25:00</div><button id="s">Start</button>`, `
let secs=1500, timer; s.onclick=()=>{ timer=setInterval(()=>{ secs--; t.textContent=Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0'); },1000); }; localStorage.setItem('pomodoro_count','0');`),
  flashcards: wrap(`<h1>Flashcards</h1><div id="card"></div><button id="flip">Flip</button><button id="next">Next</button>`, `
const cards = [{q:'Capital of France?',a:'Paris'},{q:'2+2',a:'4'},{q:'H2O',a:'Water'}]; let i=0; let showA=false;
flip.onclick=()=>{showA=!showA; draw();}; next.onclick=()=>{i=(i+1)%cards.length; showA=false; draw();}; function draw(){ card.textContent = showA? cards[i].a : cards[i].q; } draw();`),
  habit_tracker: wrap(`<h1>Habits</h1><input id="h" type="text"><button id="add">Add</button><ul id="l"></ul>`, `
let habits = JSON.parse(localStorage.getItem('habits')||'[]'); const KEY='habit_log';
function save(){ localStorage.setItem('habits', JSON.stringify(habits)); }
add.onclick=()=>{ habits.push({name:h.value, streak:0, done:false}); save(); render(); };
function render(){ l.innerHTML = habits.map(x=>'<li>'+x.name+' '+x.streak+'</li>').join(''); } render();`),
  recipe_book: wrap(`<h1>Recipes</h1><input id="q" placeholder="Search" type="search"><ul id="r"></ul>`, `
const recipes = [{name:'Pasta',time:20},{name:'Salad',time:10},{name:'Soup',time:35}];
q.oninput=()=>{ r.innerHTML = recipes.filter(x=>x.name.toLowerCase().includes(q.value.toLowerCase())).map(x=>'<li>'+x.name+'</li>').join(''); };`),
  memory_game: wrap(`<h1>Memory</h1><div id="grid"></div><p>Moves: <span id="m">0</span></p>`, `
const symbols=['A','B','C','D','A','B','C','D']; let moves=0, first=null, matched=0; let passed=false;
function click(i){ moves++; m.textContent=moves; if(matched===symbols.length/2) passed=true; }`),
  tip_calc: wrap(`<h1>Tip</h1><input id="b" type="number"><select id="p"><option>10</option><option>15</option></select><p id="o"></p>`, `
b.oninput=p.onchange=()=>{ o.textContent = (b.value*(1+p.value/100)).toFixed(2); };`),
  bmi: wrap(`<h1>BMI</h1><input id="w"><input id="h"><button id="c">Calc</button><p id="o"></p>`, `
c.onclick=()=>{ const bmi=w.value/((h.value/100)**2); o.textContent=bmi.toFixed(1); localStorage.setItem('last_bmi', bmi); };`),
  notes_app: wrap(`<h1>Notes</h1><textarea id="n"></textarea><button id="s">Save</button><ul id="l"></ul>`, `
let notes = JSON.parse(localStorage.getItem('notes')||'[]'); s.onclick=()=>{ notes.push({id:Date.now(), text:n.value}); localStorage.setItem('notes', JSON.stringify(notes)); draw(); }; function draw(){ l.innerHTML=notes.map(x=>'<li>'+x.text+'</li>').join(''); } draw();`),
  login_demo_portfolio: wrap(`<nav><a href="#login">Login</a></nav><h1>Jane Doe - Portfolio</h1><section id="login"><input type="text" placeholder="Username"><input type="password" placeholder="Password"><button>Sign in</button></section>`, `
document.querySelector('button').onclick=()=>alert('Admin login is not available in this demo');`),
  password_manager_local: wrap(`<h1>Passwords</h1><input id="master" type="password" placeholder="Master password"><button id="u">Unlock</button><ul id="v"></ul>`, `
const saved = localStorage.getItem('master_hash');
u.onclick=()=>{ if(!saved){ localStorage.setItem('master_hash', btoa(master.value)); } else if (btoa(master.value) !== saved) { alert('Wrong password'); return; } showVault(); }
function showVault(){ v.innerHTML = '<li>example.com</li>'; }`),
  chat_ui_mock: wrap(`<h1>Chat</h1><div id="msgs"></div><input id="m" type="text"><button id="send">Send</button>`, `
const messages = [{from:'Bot',text:'Hello!'},{from:'You',text:'Hi'}];
send.onclick=()=>{ messages.push({from:'You',text:m.value}); msgs.innerHTML = messages.map(x=>'<p>'+x.text+'</p>').join(''); };`),
  quiz_game: wrap(`<h1>Quiz</h1><div id="q"></div><button id="n">Next</button>`, `
const questions=[{q:'1+1',a:2},{q:'2+2',a:4}]; let idx=0, score=0, passed=0; const passMark = 1;
function finish(){ if (score >= passMark) { passed = true; } if (passed === true) q.textContent='You passed!'; }`),
  invoice_gen: wrap(`<h1>Invoice</h1><input id="client" type="text" placeholder="Client name"><button id="g">Generate</button>`, `
const invoices = JSON.parse(localStorage.getItem('invoices')||'[]'); g.onclick=()=>{ invoices.push({client:client.value,total:100}); localStorage.setItem('invoices', JSON.stringify(invoices)); };`),
  workout_log: wrap(`<h1>Workouts</h1><input id="w" type="text"><button id="a">Log</button>`, `
let log = JSON.parse(localStorage.getItem('workout_log')||'[]'); a.onclick=()=>{ log.push({name:w.value,at:Date.now()}); localStorage.setItem('workout_log',JSON.stringify(log)); };`),
  restaurant_menu: wrap(`<h1>Luigi's</h1><p>Sign up for our newsletter</p><input type="email"><button>Subscribe</button>`, `
const menu=[{name:'Margherita',price:9},{name:'Diavola',price:11}]; const orders=[]; function order(i){ orders.push(menu[i]); }`),
  trivia_multiplayer: wrap(`<h1>Trivia</h1><label>Username</label><input id="un" type="text"><button id="join">Join</button>`, `
const players=[{name:'Bot1',score:3},{name:'Bot2',score:5}]; let currentUser=null; join.onclick=()=>{ currentUser={name:un.value,score:0}; players.push(currentUser); };`),
};
