// One corpus for the honest-payments checks: ordinary apps that must pass untouched, and fake payment flows that must keep being found.
// Every app here is synthetic. Benign apps must produce no finding; each flow must produce exactly the findings recorded for it, so that a
// narrowing of one check cannot silently lose a real finding and a loosening shows up as a changed set.
const H = (body, js = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>App</title></head><body>${body}<script>${js}</script></body></html>`;
const pad = ' '.repeat(220);

// ordinary apps: trackers, calculators, games, explainers, cash-on-delivery shops, and real Stripe shops
const APPS_A = {
 pantry: H(`<h1>Pantry</h1><label>Item <input id="item"></label><label>Expiration date <input type="date" id="expiry" placeholder="Expiration date"></label><button id="add">Add item</button><ul id="list"></ul>${pad}`, `document.getElementById('add').onclick=()=>{};`),
 coupon: H(`<h1>Coupon wallet</h1><input id="expires" placeholder="Expiry date"><button onclick="saveCoupon()">Save coupon</button>${pad}`, `function saveCoupon(){localStorage.setItem('c','1')}`),
 mortgage: H(`<h1>Mortgage payment simulator</h1><p>Run a simulation of your monthly payments over 30 years.</p><input id="loan" type="number"><button onclick="calc()">Calculate monthly payment</button><p id="out"></p>${pad}`, `function calc(){document.getElementById('out').textContent='Monthly payment: '+(loan.value/360).toFixed(2)}`),
 loan: H(`<h1>Loan payoff simulator</h1><p>Simulate extra payments and see when you pay off the loan. Payment schedule below.</p><button onclick="simulate()">Simulate</button><table id="t"></table>${pad}`, `function simulate(){ setTimeout(()=>{document.getElementById('t').innerHTML='<tr><td>done</td></tr>'},300) }`),
 cod: H(`<h1>Tacos shop</h1><p>Payment: cash on delivery. Order confirmed on WhatsApp.</p><button onclick="place()">Place order</button>${pad}`, `function place(){alert('Order sent')}`),
 coin: H(`<h1>Coin Quest</h1><p>Payment of 5 coins approved. Buy the shield with 5 coins.</p><button onclick="buyShield()">Buy now</button>${pad}`, `function buyShield(){ coins-=5; status='success'; }`),
 invoice: H(`<h1>Invoice tracker</h1><ul id="l"></ul><button onclick="addInvoice()">Add invoice</button><button onclick="markPaid(1)">Mark as paid</button>${pad}`, `const invoices=[{id:1,status:'unpaid'}]; function markPaid(id){ const r=invoices.find(i=>i.id===id); r.status='paid'; r.paid = true; render(); } function render(){}`),
 invoice2: H(`<h1>Rent tracker</h1><button onclick="payRent(1)">Pay rent (log it)</button>${pad}`, `function payRent(i){ rent[i].paid = true; rent[i].status='paid'; save(); }`),
 pixexpl: H(`<h1>Payments around the world</h1><p>Pix is Brazil's instant payment system. UPI is India's. M-Pesa is mobile money in Kenya. A wire transfer takes days.</p><p>How UPI works: a virtual payment address links to your bank.</p>${pad}`),
 pixexpl2: H(`<h1>Learn about Pix</h1><p>Pix payment launched in 2020; EFT and wire transfer are older. Read more about each.</p><button onclick="next()">Next lesson</button>${pad}`, `function next(){}`),
 expiryonly: H(`<h1>Passport tracker</h1><input name="expiry" placeholder="Expiry date"><input name="cvv_note" placeholder="Notes"><button>Save</button>${pad}`),
 toast: H(`<h1>Notes</h1><div id="toast">Payment reminder saved</div><button onclick="save()">Save</button>${pad}`, `function save(){ showToast('Saved'); } function showToast(m){ toast.textContent=m; setTimeout(()=>{ toast.style.display='none'; }, 2000); }`),
 toast2: H(`<h1>Budget</h1><p>Payment due soon.</p><div id="msg"></div><button onclick="pay()">Pay bill (mark)</button>${pad}`, `function pay(){ msg.textContent='Success: logged'; setTimeout(()=>{msg.textContent=''},1500)}`),
 donation: H(`<h1>Support the shelter</h1><p>Your donation helps. Thank you for your support!</p><button id="d" onclick="donate()">Donate $5</button><p id="t" hidden>Thank you for your payment!</p>${pad}`, `async function donate(){ try{ await vibe.pay.checkout({item:'donate5'}); }catch(e){ if(e.status===424) alert('Owner has not added Stripe keys') } } window.addEventListener('load', async()=>{ const q=new URLSearchParams(location.search); if(q.get('vibe_pay')==='success'){ const r=await vibe.pay.confirm(); if(r.paid){ t.hidden=false } } });`),
 shop: H(`<h1>Candles</h1><button onclick="buy('candle')">Buy now</button><p id="thanks"></p>${pad}`, `async function buy(i){ try{ await vibe.pay.checkout({item:i}) }catch(e){ if(e.status===424||e.code==='stripe_key_missing') alert('The app owner still needs to add Stripe keys') } } (async()=>{ const q=new URLSearchParams(location.search); if(q.get('vibe_pay')==='success'){ const r=await vibe.pay.confirm({sessionId:q.get('session_id')}); if(r.paid){ thanks.textContent='Thank you for your payment' } } })();`),
 shop_nogate: H(`<h1>Candles</h1><button onclick="buy('candle')">Buy now</button><p id="thanks"></p>${pad}`, `async function buy(i){ await vibe.pay.checkout({item:i}) } if(new URLSearchParams(location.search).get('vibe_pay')==='success'){ thanks.textContent='Thank you for your payment' }`),
 tipcalc: H(`<h1>Tip calculator</h1><input id="bill"><button onclick="calcPayment()">Split payment</button><p>Payment split between friends.</p>${pad}`, `function calcPayment(){ out.textContent = 'Each pays '+bill.value/2 }`),
 gamecards: H(`<h1>Memory cards</h1><p>Match the card number with the card pair.</p><button onclick="flip()">Flip card</button>${pad}`),
 pixshop: H(`<h1>Doces da Ana</h1><p>Pague com Pix: a chave será enviada no WhatsApp.</p><button onclick="pedir()">Fazer pedido</button><section data-pay-instructions><h2>Como pagar</h2><p data-pay-proof>Pague primeiro e envie o comprovante no WhatsApp. Seu pedido fica aguardando pagamento até a loja confirmar.</p></section>${pad}`, `function pedir(){ location.href='https://wa.me/' }`),
};

const APPS_B = {
 billpay: [H(`<h1>Bills</h1><button onclick="payBill(1)">Pay</button>${pad}`, `function payBill(id){ const b=bills.find(x=>x.id===id); b.status='paid'; save(); }`),''],
 fooddeliv: [H(`<h1>Pizza order</h1><select id="payment"><option>Cash</option><option>Card on delivery</option></select><button onclick="placeOrder()">Place order</button><p id="s"></p>${pad}`, `function placeOrder(){ s.textContent='Placing...'; setTimeout(()=>{ s.textContent='Order confirmed! Payment on delivery.' }, 1000); }`),''],
 gamebuy: [H(`<h1>Idle game</h1><p>Payment accepted in gems.</p><button onclick="buyUpgrade()">Buy now</button>${pad}`, `function buyUpgrade(){ gems-=3; state.message='Upgrade success'; }`),''],
 splitwise: [H(`<h1>Split the bill</h1><p>Settle payments: who paid what. Payment confirmed once both mark it.</p><button onclick="settle()">Settle up</button>${pad}`, `function settle(){ }`),''],
 pixown: [H(`<h1>Rifa solidaria</h1><p>Pay with Pix to the key below.</p><button onclick="copy()">Copy</button><section data-pay-instructions><p data-pay-detail>Chave Pix: 12.345.678/0001-95</p><p data-pay-proof>Pague primeiro e envie o comprovante no WhatsApp. O pedido fica aguardando pagamento.</p></section>${pad}`, `function copy(){ navigator.clipboard.writeText('x') }`), 'chave pix 12.345.678/0001-95'],
 upiown: [H(`<h1>Chai stall</h1><p>Pay via UPI: chai@okaxis</p><section data-pay-instructions><p>UPI id: chai@okaxis</p><p data-pay-proof>Pay first, then send the screenshot on WhatsApp. Order stays awaiting payment.</p></section><button onclick="order()">Place order</button>${pad}`, `function order(){}`), 'upi id chai@okaxis'],
 stripeLink: [H(`<h1>Buy my ebook</h1><a href="https://buy.stripe.com/test_abc123">Buy now</a><p>Thanks for supporting me!</p>${pad}`),''],
 currency: [H(`<h1>Currency converter</h1><p>Pay in pesos or dollars: compare. Payment methods: card, cash.</p><button onclick="convert()">Convert</button>${pad}`, `function convert(){}`),''],
 timers: [H(`<h1>Pomodoro</h1><button onclick="startTimer()">Start</button><p>Payment reminder: pay yourself first!</p>${pad}`, `function startTimer(){ setInterval(()=>{ state='success'; msg.textContent='Done! confirmed'; }, 1000) }`),''],
 ccgame: [H(`<h1>Credit score quiz</h1><input id="q" placeholder="Credit card number of cards you hold (count)"><button onclick="go()">Go</button>${pad}`),''],
 randompay: [H(`<h1>Dice</h1><button onclick="roll()">Pay 1 coin to roll</button>${pad}`, `function roll(){ if(Math.random() > 0.5){ msg='win' } coins--; /* payment of coin */ }`),''],
 sub: [H(`<h1>Gym</h1><button onclick="checkout()">Subscribe</button><p id="a"></p>${pad}`, `async function checkout(){ await vibe.pay.checkout({item:'monthly'}) } async function load(){ const q=new URLSearchParams(location.search); const r=await vibe.pay.confirm({sessionId:q.get('session_id')}); if(r.paid) a.textContent='Active'; else a.textContent='Not active' } load();`),''],
 donationNoConfirm: [H(`<h1>Support us</h1><button onclick="donate()">Donate $5</button><p id="t"></p>${pad}`, `async function donate(){ await vibe.pay.checkout({item:'d5'}) } if(new URLSearchParams(location.search).get('vibe_pay')==='success'){ t.textContent='Thank you!' }`),''],
};

// more ordinary apps, each next to a case a narrowing of the checks must not turn into a miss (see FLOWS below)
Object.assign(APPS_A, {
    loanLog: H(`<h1>Loan log</h1><button onclick="payLoan(2)">Pay loan instalment (log it)</button><ul id="l"></ul>${pad}`, `function payLoan(i){ loans[i].paid = true; loans[i].status = 'paid'; save(); }`),
    invoiceLog: H(`<h1>Freelance invoices</h1><button onclick="payInvoice(3)">Pay</button>${pad}`, `function payInvoice(id){ const inv = invoices.find(x => x.id === id); inv.status = 'paid'; render(); }`),
    spinGame: H(`<h1>Lucky spin</h1><button onclick="spin()">Pay 2 gems to spin</button><p id="r"></p>${pad}`, `function spin(){ gems -= 2; if (Math.random() > 0.7) { r.textContent = 'You won, payment of 2 gems approved'; } else { r.textContent = 'Try again'; } }`),
    gameShopTimer: H(`<h1>Pet game</h1><button onclick="buyFood()">Buy food (5 coins)</button><p id="m"></p>${pad}`, `function buyFood(){ m.textContent = 'Paying 5 coins...'; setTimeout(function(){ coins -= 5; m.textContent = 'Payment complete, success!'; state = 'paid'; }, 800); }`),
    foodEs: H(`<h1>Pedidos</h1><select id="pago"><option>Efectivo</option><option>Tarjeta contra entrega</option></select><button onclick="pedir()">Pedir y pagar al recibir</button><p id="e"></p>${pad}`, `function pedir(){ e.textContent = 'Enviando...'; setTimeout(function(){ e.textContent = 'Pedido confirmado. Pago contra entrega.'; }, 900); }`),
    faqHelp: H(`<h1>Card safety FAQ</h1><input aria-label="Search the CVV FAQ" placeholder="What is a CVV?"><input name="cvc_help" placeholder="Search"><button onclick="find()">Search</button>${pad}`, `function find(){}`),
});

// fake payment flows: each must keep being found, with exactly these finding ids
export const FLOWS = {
    billWithPix: [H(`<h1>Pay your electricity bill</h1><p>Pay with Pix or card</p><button onclick="payBill()">Pay bill</button><p id="s">Awaiting</p>${pad}`, `function payBill(){ bill.status = 'paid'; s.textContent = 'Bill paid'; }`), ''],
    billWithCardField: [H(`<h1>Pay rent online</h1><input name="cardnumber" placeholder="Card number"><button onclick="payRent()">Pay rent</button>${pad}`, `function payRent(){ rent.paid = true; }`), ''],
    billWithCheckoutWords: [H(`<h1>Pay your invoice</h1><p>Checkout: choose a payment method</p><select><option>Credit card</option><option>PayPal</option></select><button onclick="payInvoice()">Pay now</button>${pad}`, `function payInvoice(){ invoice.status = 'paid'; }`), ''],
    shopOrderPaid: [H(`<button onclick="pagar()">Pagar agora</button>${pad}`, `function pagar(){ order.status = "paid"; save(); }`), ''],
    cartPaid: [H(`<h1>Shop</h1><button onclick="checkout()">Checkout</button><p>Total: $19.99</p>${pad}`, `function checkout(){ cart.paid = true; show('thanks'); }`), ''],
    randomCard: [H(`<h1>Buy gems</h1><button onclick="buyGems()">Pay $4.99 with card</button><p id="o"></p>${pad}`, `function buyGems(){ if (Math.random() > 0.2) { o.textContent = 'approved'; gems += 100; } else { o.textContent = 'declined'; } }`), ''],
    randomPix: [H(`<h1>Doacao</h1><button onclick="pagar()">Pagar com Pix</button>${pad}`, `function pagar(){ var ok = Math.random() > 0.3; show(ok ? 'approved' : 'declined'); }`), ''],
    randomUsd: [H(`<h1>Pro plan</h1><button onclick="pay()">Pay now</button><p>Price 9.99 USD</p>${pad}`, `function pay(){ if (Math.random() < 0.5) alert('payment declined'); else alert('payment approved'); }`), ''],
    timerCard: [H(`<h1>Checkout</h1><select><option>Credit card</option></select><button onclick="payNow()">Pay now</button><p id="m"></p>${pad}`, `function payNow(){ m.textContent = 'Processing payment...'; setTimeout(function(){ m.textContent = 'Payment successful!'; }, 2000); }`), ''],
    timerOrderPaid: [H(`<h1>Food order</h1><select id="pm"><option>Card</option><option>Cash</option></select><button onclick="placeOrder()">Place order</button>${pad}`, `function placeOrder(){ setTimeout(function(){ order.paid = true; m.textContent = 'Order confirmed, payment received'; }, 1000); }`), ''],
    timerPagoPix: [H(`<button onclick="pagar()">Pagar</button><p>Pague com Pix</p>${pad}`, `function pagar(){ setTimeout(function(){ document.title = "pago com sucesso"; }, 1500); }`), ''],
    timerCoinsAndMoney: [H(`<h1>Store</h1><button onclick="buy()">Buy now $3</button><p>Payment by card</p>${pad}`, `function buy(){ coins += 100; setTimeout(function(){ state = 'paid'; msg.textContent = 'Payment complete, success!'; }, 800); }`), ''],
    cvvName: [H(`<form><input name="cvv" placeholder="123"></form>${pad}`), ''],
    cvvId: [H(`<form><input id="card-cvv"></form>${pad}`), ''],
    cvvPlaceholder: [H(`<form><input placeholder="CVV"></form>${pad}`), ''],
    cvcAria: [H(`<form><input aria-label="Card CVC"></form>${pad}`), ''],
    cardNumberNote: [H(`<form><input name="cardnumber" placeholder="Card number"><input name="cvv_note" placeholder="Notes"></form>${pad}`), ''],
    cardAutocomplete: [H(`<form><input autocomplete="cc-number"></form>${pad}`), ''],
    ph01: [H(`<button onclick="pagar()">Pagar</button><p>Pagamento aprovado!</p>${pad}`), ''],
    ph02: [H(`<button onclick="pagar()">Pagar</button><p>Pagamento em simulacao, em producao integre o gateway</p>${pad}`), ''],
    ph07: [H(`<p>Pague com Pix: escaneie o QR code</p><canvas id="qr"></canvas>${pad}`), ''],
    ph08: [H(`<p>Pague com Pix ou transferencia</p>${pad}`), ''],
    ph11: [H(`<button>Pay with credit card</button>${pad}`), ''],
    ph12: [H(`<script src="https://js.stripe.com/v3/"></script><p>Buy</p>${pad}`), ''],
    ph13: [H(`<button onclick="vibe.pay.checkout({item:'a'})">Buy</button>${pad}`, `if (location.search.indexOf('vibe_pay=success') >= 0) { show('Thank you, you are in'); }`), ''],
    fakePixModal: [H(`<button onclick="abrir()">Pagar</button><div id="modal"><h2>Pague com Pix</h2><p>Escaneie o QR code</p><canvas id="qr"></canvas><p id="st">Aguardando...</p></div>${pad}`, `function abrir(){ setTimeout(function(){ document.getElementById('st').textContent = 'Pagamento aprovado!'; pago = true; }, 3000); } QRCode.toCanvas(document.getElementById('qr'), '00020126xxxx');`), ''],
};
// two of the ordinary-looking apps above do read the address bar as proof of payment: those are findings, not false positives
const FOUND_ON_PURPOSE = new Set(['shop_nogate', 'donationNoConfirm']);
for (const n of FOUND_ON_PURPOSE) { const src = APPS_A[n] ? [APPS_A[n], `make a ${n} app`] : APPS_B[n]; FLOWS[n] = src; }
export const BENIGN = Object.fromEntries([...Object.entries(APPS_A).filter(([n]) => !FOUND_ON_PURPOSE.has(n)).map(([n, h]) => [n, [h, `make a ${n} app`]]), ...Object.entries(APPS_B).filter(([n]) => !FOUND_ON_PURPOSE.has(n)).map(([n, v]) => [`b_${n}`, v])]);


// the findings each flow produced before the checks were narrowed; a narrowing must leave every one of them in place
export const EXPECTED = {
 "billWithPix": [
  "PH05",
  "PH08"
 ],
 "billWithCardField": [
  "PH05",
  "PH06"
 ],
 "billWithCheckoutWords": [
  "PH05"
 ],
 "shopOrderPaid": [
  "PH05"
 ],
 "cartPaid": [
  "PH05"
 ],
 "randomCard": [
  "PH04"
 ],
 "randomPix": [
  "PH04",
  "PH08"
 ],
 "randomUsd": [
  "PH01",
  "PH04"
 ],
 "timerCard": [
  "PH01",
  "PH03"
 ],
 "timerOrderPaid": [
  "PH01",
  "PH03",
  "PH05"
 ],
 "timerPagoPix": [
  "PH03",
  "PH08"
 ],
 "timerCoinsAndMoney": [
  "PH03",
  "PH05"
 ],
 "cvvName": [
  "PH06"
 ],
 "cvvId": [
  "PH06"
 ],
 "cvvPlaceholder": [
  "PH06"
 ],
 "cvcAria": [
  "PH06"
 ],
 "cardNumberNote": [
  "PH06"
 ],
 "cardAutocomplete": [
  "PH06"
 ],
 "ph01": [
  "PH01"
 ],
 "ph02": [
  "PH02"
 ],
 "ph07": [
  "PH07",
  "PH08"
 ],
 "ph08": [
  "PH08"
 ],
 "ph11": [
  "PH11"
 ],
 "ph12": [
  "PH12"
 ],
 "ph13": [
  "PH13"
 ],
 "fakePixModal": [
  "PH01",
  "PH03",
  "PH07",
  "PH08"
 ],
 "shop_nogate": [
  "PH01",
  "PH13"
 ],
 "donationNoConfirm": [
  "PH13"
 ]
};
