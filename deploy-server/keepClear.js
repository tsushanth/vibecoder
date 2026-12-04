// The fixed bar at the bottom of a published page must not sit on top of the app's own controls (a bottom tab bar, a floating
// button, a full-height layout). This runs in the page: it moves what is anchored to the bottom up by the bar's height.
// Switched off with BAR_KEEP_CLEAR=false (promoBar.js).

export const KEEP_CLEAR_SCRIPT = `(function () {
  var bar = document.getElementById('vb-ad');
  if (!bar || !window.getComputedStyle) return;
  var moved = [], bodyPadding = null, timer = null, observer = null;
  function set(el, name, value) {
    moved.push([el, name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)]);
    el.style.setProperty(name, value, 'important');
  }
  function restore() {
    for (var i = moved.length - 1; i >= 0; i--) {
      var m = moved[i];
      if (m[2]) m[0].style.setProperty(m[1], m[2], m[3]); else m[0].style.removeProperty(m[1]);
      m[0].__vbMoved = false;
    }
    moved = [];
    bodyPadding = null;
  }
  function anchored(h, vh) {
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length && i < 4000; i++) {
      var el = all[i];
      if (el.__vbMoved || el === bar || bar.contains(el)) continue;
      var cs = getComputedStyle(el);
      var fixed = cs.position === 'fixed';
      if (!fixed && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.top >= vh) continue;
      if (fixed) {
        if (r.bottom <= vh - h + 1) continue;
        el.__vbMoved = true;
        if (r.height > vh * 0.6) { set(el, 'bottom', h + 'px'); set(el, 'max-height', 'calc(100% - ' + h + 'px)'); }
        else set(el, 'bottom', ((parseFloat(cs.bottom) || 0) + h) + 'px');
      } else {
        var b = parseFloat(cs.bottom);
        if (isNaN(b) || b >= h) continue;
        el.__vbMoved = true;
        set(el, 'bottom', (b + h) + 'px');
      }
    }
  }
  // A layout exactly as tall as the screen (height: 100vh) keeps its last row under the bar when the page cannot scroll it free.
  function fullHeight(h, vh) {
    var doc = document.scrollingElement || document.documentElement;
    var locked = /hidden|clip/.test(getComputedStyle(document.body).overflowY + getComputedStyle(document.documentElement).overflowY);
    if (!locked && doc.scrollHeight - vh > h + 4) return;
    var kids = document.body.getElementsByTagName('*');
    for (var i = 0; i < kids.length && i < 400; i++) {
      var el = kids[i];
      if (el === bar || bar.contains(el) || el.__vbMoved) continue;
      var r = el.getBoundingClientRect();
      if (Math.abs(r.height - vh) > 1 || Math.abs(r.top) > 1) continue;
      if (getComputedStyle(el).position === 'fixed') continue;
      el.__vbMoved = true;
      set(el, 'box-sizing', 'border-box');
      set(el, 'min-height', (vh - h) + 'px');
      if (el.getBoundingClientRect().height > vh - h + 1) set(el, 'height', (vh - h) + 'px');
    }
  }
  function run() {
    if (observer) observer.disconnect();
    var h = bar.offsetHeight, vh = window.innerHeight;
    if (h) {
      if (bodyPadding === null) {
        // room under the page's last content, on top of whatever space the app already keeps there
        var exact = Math.abs(document.body.getBoundingClientRect().height - vh) <= 1;
        bodyPadding = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
        set(document.body, 'padding-bottom', (bodyPadding + h) + 'px');
        if (exact) set(document.body, 'box-sizing', 'border-box'); // a body exactly one screen tall stays one screen tall
      }
      anchored(h, vh);
      fullHeight(h, vh);
    }
    if (observer) { observer.takeRecords(); watch(); }
  }
  function later() { if (!timer) timer = setTimeout(function () { timer = null; run(); }, 400); }
  function watch() { observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] }); }
  if (window.MutationObserver) { observer = new MutationObserver(later); watch(); }
  window.addEventListener('resize', function () { restore(); later(); });
  window.addEventListener('load', later);
  document.addEventListener('transitionend', later, true);
  run();
})();`;
