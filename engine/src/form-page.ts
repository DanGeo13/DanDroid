/**
 * The code that runs inside a web page to see what its form asks for, and to fill it in. Fixed code, no AI: only
 * these scripts are ever sent (live-browser.ts), and none of them presses anything that sends the form.
 *
 * What's already typed is never read out, only whether a box has something in it. Password, card, bank and code
 * boxes are only counted: they are the person's to fill in.
 */
export interface PageField {
  id: string;
  kind: "text" | "choice" | "pick" | "tick";
  type: string;
  label: string;
  /** The heading or group it sits under ("Driver", "Emergency contact"). */
  section: string;
  auto: string;
  hint: string;
  required: boolean;
  filled: boolean;
  /** The page's own complaint about what's in it. */
  bad?: string;
  options?: string[];
  max?: number;
}
export interface PageForm {
  fields: PageField[];
  /** The button that would send the form or go to the next page. Only ever pressed by the person's own tap. */
  next?: { id: string; label: string };
  /** What on this page only the person can do. */
  yours: ("password" | "code" | "payment" | "private" | "robot" | "payframe")[];
}

const LIB = String.raw`
var A='data-dd-field';
function clean(s,n){return String(s||'').replace(/\s+/g,' ').trim().slice(0,n||140);}
function vis(e){var r=e.getBoundingClientRect();if(r.width<2||r.height<2)return false;for(var n=e;n&&n.nodeType===1;n=n.parentElement){var c=getComputedStyle(n);if(c.display==='none'||c.visibility==='hidden'||parseFloat(c.opacity)===0||n.getAttribute('aria-hidden')==='true')return false;}return r.right>0&&r.bottom+scrollY>0;}
function shows(e){if(vis(e))return true;return /^(radio|checkbox)$/.test(e.type)&&e.labels&&Array.prototype.some.call(e.labels,vis);}
function byIds(v){return String(v||'').split(/\s+/).map(function(i){var x=i&&document.getElementById(i);return x?x.innerText:'';}).join(' ');}
function labelOf(e){
  var l=e.labels&&e.labels.length?Array.prototype.map.call(e.labels,function(x){var c=x.cloneNode(true);c.querySelectorAll('select,option,input,textarea,script,style').forEach(function(q){q.remove();});return c.textContent;}).join(' '):'';
  l=clean(l)||clean(byIds(e.getAttribute('aria-labelledby')))||clean(e.getAttribute('aria-label'));
  if(!l){var p=e.previousElementSibling;if(p&&/^(LABEL|SPAN|P|B|STRONG|DIV)$/.test(p.tagName)&&!p.querySelector('input,select,textarea'))l=clean(p.innerText,80);}
  return l||clean(e.placeholder)||clean(e.title)||clean(String(e.name||e.id||'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_\-.\[\]]+/g,' '));
}
function sectionOf(e){
  var f=e.closest('fieldset');var g=f&&f.querySelector('legend');var s=g?g.innerText:'';
  var r=e.closest('[role=radiogroup],[role=group]');if(r)s+=' '+(r.getAttribute('aria-label')||byIds(r.getAttribute('aria-labelledby')));
  if(!clean(s)){for(var n=e,i=0;n&&i<7&&!clean(s);n=n.parentElement,i++){for(var p=n.previousElementSibling,j=0;p&&j<12;p=p.previousElementSibling,j++){if(/^H[1-6]$/.test(p.tagName)){s=p.innerText;break;}}}}
  return clean(s,80).replace(/\s*(\*|\(required\))\s*:?\s*$/i,'');
}
function mark(e){var v=e.getAttribute(A);if(!v){window.__ddn=(window.__ddn||0)+1;v='f'+window.__ddn+'x'+Math.random().toString(36).slice(2,6);e.setAttribute(A,v);}return v;}
function get(id){return document.querySelector('['+A+'="'+id+'"]');}
function mates(e){var root=e.form||document;return Array.prototype.filter.call(root.querySelectorAll('input[type=radio]'),function(x){return x.name===e.name&&x.form===e.form;});}
var NOTREAL=/^\s*($|[-–—.]+|(please )?(select|choose|pick)\b)/i;
function secretKind(e){
  var a=String(e.getAttribute('autocomplete')||'').toLowerCase(),t=(labelOf(e)+' '+(e.name||'')+' '+(e.id||'')+' '+(e.placeholder||'')).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_\-]+/g,' ').toLowerCase();
  if(e.type==='password'||/password/.test(a)||/\bpass ?(word|code|phrase)\b/.test(t))return 'password';
  if(/one-time/.test(a)||/\b(otp|one time (code|password|pin)|(verification|security|authentication|sms|2fa) code|pin)\b/.test(t)&&!/\bcvv|cvc|card\b/.test(t))return 'code';
  if(/^cc-|\bcc-/.test(a)||/\b(card ?(number|no)|name on card|card ?holder|cvv|cvc|cvn|csc|expiry|expiration)\b/.test(t))return 'payment';
  if(/\b(bsb|account (number|no)|iban|swift|routing number)\b/.test(t))return 'payment';
  if(/\b(tax file|tfn|medicare|passport|(driver'?s?|drivers?) licen[cs]e|licen[cs]e (number|no)|crn|centrelink|social security|ssn)\b/.test(t)&&!/\bplate\b/.test(t))return 'private';
  return '';
}
function controls(){
  var all=Array.prototype.filter.call(document.querySelectorAll('input,select,textarea'),function(e){
    if(/^(hidden|submit|button|reset|image|search|file|range|color)$/.test(e.type)||e.disabled||e.readOnly&&!e.value)return false;
    if(e.closest('[role=search]')||/^(q|s|search|query)$/i.test(e.name||''))return false;
    return shows(e);
  });
  // The form with the most to fill in, not the newsletter box beside it.
  var groups=[];all.forEach(function(e){var f=e.form||null,g=groups.filter(function(x){return x.f===f;})[0];if(!g)groups.push(g={f:f,list:[]});g.list.push(e);});
  groups.sort(function(a,b){return b.list.length-a.list.length;});
  return groups[0]||{f:null,list:[]};
}
`;

const READ = String.raw`
function readForm(){
  var g=controls(),yours={},seen={},fields=[],marked=g.list.some(function(e){return e.required||e.getAttribute('aria-required')==='true';});
  g.list.forEach(function(e){
    var sec=secretKind(e);if(sec){if(!e.value&&(sec!=='private'||e.required||!marked))yours[sec]=1;return;}
    var req=e.required||e.getAttribute('aria-required')==='true',label=labelOf(e),bad='';
    try{if(!/^(radio|checkbox)$/.test(e.type)&&e.value&&e.willValidate&&!e.checkValidity())bad=clean(e.validationMessage,120);}catch(x){}
    if(e.getAttribute('aria-invalid')==='true'&&e.value&&!/^(radio|checkbox)$/.test(e.type))bad=bad||clean(byIds(e.getAttribute('aria-errormessage')||e.getAttribute('aria-describedby')),120)||'The page did not accept this';
    var f={type:e.type||'text',label:label,section:sectionOf(e),auto:clean(e.getAttribute('autocomplete')).toLowerCase(),hint:clean(e.placeholder,60)};
    if(e.type==='radio'){
      if(!e.name||seen[e.name])return;seen[e.name]=1;
      var m=mates(e).filter(shows),q=f.section||clean(e.name.replace(/[_\-]+/g,' '));
      f.kind='pick';f.label=q;f.options=m.map(labelOf);f.required=req||m.some(function(x){return x.required;});f.filled=m.some(function(x){return x.checked;});
    }else if(e.type==='checkbox'){f.kind='tick';f.required=req;f.filled=e.checked;}
    else if(e.tagName==='SELECT'){
      if(e.multiple)return;
      f.kind='choice';f.options=Array.prototype.map.call(e.options,function(o){return NOTREAL.test(o.text)||o.disabled?'':clean(o.text,80);}).slice(0,400);
      f.required=req;f.filled=e.selectedIndex>=0&&!!f.options[e.selectedIndex];
      if(f.filled&&e.selectedIndex===0&&!e.options[0].defaultSelected&&!e.hasAttribute('data-dd-done'))f.type='select-first';
    }else{f.kind='text';f.required=req;f.filled=!!String(e.value||'').trim();if(e.maxLength>0)f.max=e.maxLength;}
    if(/\*\s*:?$/.test(f.label)||/\(required\)/i.test(f.label))f.required=true;
    f.label=f.label.replace(/\s*(\*|\(required\))\s*:?\s*$/i,'').replace(/\s*:$/,'');
    if(bad)f.bad=bad;f.id=mark(e);fields.push(f);
  });
  Array.prototype.forEach.call(document.querySelectorAll('iframe'),function(e){
    if(!vis(e))return;var t=((e.src||'')+' '+(e.title||'')+' '+(e.name||'')).toLowerCase();
    if(/recaptcha|hcaptcha|turnstile|captcha/.test(t)){if(e.getBoundingClientRect().height>40)yours.robot=1;}
    else if(/stripe|braintree|adyen|payment|card|eway|paypal|securefields|hostedfields/.test(t))yours.payframe=1;
  });
  var root=g.f||document,btns=g.list.length?Array.prototype.filter.call(root.querySelectorAll('button,input[type=submit],[role=button]'),function(b){
    var t=clean(b.innerText||b.value||b.getAttribute('aria-label'),60);if(!t||b.disabled||!vis(b))return false;
    var type=b.tagName==='A'?'':b.type;
    return (g.f?type==='submit':false)&&!/^(back|previous|cancel|clear|reset|search|log ?in|sign ?in)\b/i.test(t)||/^(next|continue|proceed|submit|save|send|apply|save (and|&) (continue|next))\b/i.test(t);
  }):[],b=btns[btns.length-1];
  var out={fields:fields.slice(0,80),yours:Object.keys(yours)};
  if(b)out.next={id:mark(b),label:clean(b.innerText||b.value||b.getAttribute('aria-label'),60)};
  return out;
}
`;

const FILL = String.raw`
function fire(e,n){e.dispatchEvent(new Event(n,{bubbles:true}));}
function put(e,v){var p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;var s=Object.getOwnPropertyDescriptor(p,'value');s.set.call(e,v);}
function fillOne(x){
  var e=get(x.id);if(!e||secretKind(e))return false;
  try{e.focus({preventScroll:true});}catch(q){}
  if(e.type==='radio'){var m=mates(e).filter(shows)[x.option];if(!m)return false;if(!m.checked)m.click();return m.checked;}
  if(e.type==='checkbox'){if(e.checked!==!!x.on)e.click();return e.checked===!!x.on;}
  if(e.tagName==='SELECT'){var o=e.options[x.option];if(!o)return false;e.selectedIndex=x.option;e.setAttribute('data-dd-done','1');fire(e,'input');fire(e,'change');fire(e,'blur');return e.selectedIndex===x.option;}
  put(e,x.text);fire(e,'input');fire(e,'change');e.dispatchEvent(new FocusEvent('blur'));e.dispatchEvent(new FocusEvent('focusout',{bubbles:true}));
  return !!String(e.value||'').trim();
}
`;

export interface Put { id: string; text?: string; option?: number; on?: boolean }

export const readScript = () => `(function(){${LIB}${READ}return JSON.stringify(readForm());})()`;
export const fillScript = (puts: Put[]) => `(function(){${LIB}${FILL}return JSON.stringify(${JSON.stringify(puts).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ")}.map(function(x,i){try{var e=get(x.id);if(e&&!i)e.scrollIntoView({block:'start'});return fillOne(x);}catch(q){return false;}}));})()`;
/** Where a marked button is, for the phone's ordinary click (which waits for the next page). */
export const selectorOf = (fieldId: string) => `[data-dd-field="${fieldId.replace(/[^a-z0-9]/gi, "")}"]`;
