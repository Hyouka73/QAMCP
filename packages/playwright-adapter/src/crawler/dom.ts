import type { Page } from 'playwright-core';
import type { ObservedLinkName } from '@qap/shared';

import type { ObservedControl, ObservedLinkPlace, ObservedView, UnopenedMenuItem } from './types.js';

/**
 * No input values, text blobs, names, IDs, HTML, data attributes or user labels leave the DOM.
 * The exception are links: `name` is read in memory to decide whether the link may be opened and is never stored, and `text`
 * is stored for links that can be chosen, except when they lead to one record, whose name may be a person's.
 * Menu elements that are not links are written down by name too: nobody could tell what was left out otherwise.
 */
export async function extractDom(page: Page, limit: number) {
  return page.evaluate((limit: number) => {
    const roles = new Set(['button', 'link', 'checkbox', 'radio', 'textbox', 'combobox', 'listbox',
      'menu', 'menubar', 'menuitem', 'navigation', 'dialog', 'tab', 'tablist', 'switch', 'slider', 'spinbutton']);
    const types = new Set(['text', 'password', 'email', 'number', 'tel', 'url', 'search', 'date', 'time',
      'datetime-local', 'month', 'week', 'checkbox', 'radio', 'file', 'hidden', 'submit', 'reset', 'button',
      'color', 'range', 'image']);
    const labels = new Set(['home', 'about', 'contact', 'help', 'search', 'inicio', 'ayuda', 'contacto', 'buscar']);
    // The name of the person who is signed in: in their own block, in the link to their profile, or opening the menu that holds the way out.
    const SESSION = /log-?out|sign-?out|salir|cerrar[-_ ]?sesi|perfil|profile|mi[-_ ]?cuenta|my[-_ ]?account/i;
    const accountOf = (el: Element): boolean => {
      for (let at: Element | null = el; at && at !== document.body && at !== document.documentElement; at = at.parentElement) {
        if (/(?:^|[-_\s])(?:user|usuario|profile|perfil|avatar|account)(?:$|[-_\s])/i.test((at.getAttribute('class') ?? '') + ' ' + at.id) &&
          !at.querySelector('main,[role="main"],table')) return true;
      }
      const says = (node: Element) => SESSION.test((node.textContent ?? '') + ' ' + (node.getAttribute('href') ?? ''));
      const href = el.getAttribute('href')?.trim() ?? '';
      if (href && !href.startsWith('#') && !/^javascript:/i.test(href)) return says(el);
      return Array.from((el.closest('li,details,.dropdown') ?? el.parentElement)?.querySelectorAll('a,button') ?? []).some(says);
    };
    const forms = Array.from(document.forms).slice(0, limit);
    const nodes = document.querySelectorAll('a[href],button,input,select,textarea,form,[role],dialog');
    const controls: ObservedControl[] = [];
    const links: Array<{ href: string; control_index: number; label?: string; download: boolean; navigation: number; place?: ObservedLinkPlace; menu: boolean; part?: 'seccion' | 'rastro'; row: boolean; account: boolean; hash: string; text: string; name: ObservedLinkName }> = [];
    const MENU = 'nav,aside,[role="navigation"],[role="menu"],[role="menubar"],[role="tree"]';
    // Many systems build the menu with plain blocks and only its class tells.
    const named = Array.from(document.querySelectorAll('div,ul,ol,section,header')).filter(node =>
      /(?:^|[-_\s])(?:menu|sidebar|sidenav|navbar|navigation|drawer)(?:$|[-_\s])/i.test((node.getAttribute('class') ?? '') + ' ' + node.id));
    const menus = new Set<Element>([...Array.from(document.querySelectorAll(MENU)), ...named]);
    const menuOf = (node: Element | null): boolean => { for (let at = node; at; at = at.parentElement) if (menus.has(at)) return true; return false; };
    // A path of navigation and a list of what was opened lately carry the names of records, and a side panel may be anything.
    const TRAIL = /breadcrumb|migas|recent|reciente|ultim[oa]s|favorit|frecuent/i;
    const without = (text: string | null) => (text ?? '').normalize('NFD').replace(/\p{M}/gu, '');
    const partOf = (link: Element): 'seccion' | 'rastro' | undefined => {
      let menu = false;
      for (let at: Element | null = link; at && at !== document.body; at = at.parentElement) {
        if (at !== link && TRAIL.test(without(at.getAttribute('class') + ' ' + at.id + ' ' + at.getAttribute('aria-label')))) return 'rastro';
        // The title of the list: "Clientes recientes".
        const title = at.previousElementSibling;
        const own = at !== link && Array.from(at.childNodes).find(node => (node.textContent ?? '').trim() !== '');
        for (const text of [title && !title.querySelector('ul,ol,li,a') && !title.matches('li,ul,ol,a') ? title.textContent : '', own && !own.contains(link) && !(own instanceof HTMLAnchorElement && !/^(?:#|javascript:|$)/i.test(own.getAttribute('href') ?? '')) ? own.textContent : '']) {
          if ((text ?? '').trim().length <= 60 && TRAIL.test(without(text))) return 'rastro';
        }
        if (menus.has(at) && (at.tagName !== 'ASIDE' || named.includes(at) || at.getAttribute('role') !== null || at.querySelector('nav,[role="navigation"],[role="menu"],[role="tree"]') !== null ||
          /(?:^|[-_\s])(?:menu|sidebar|sidenav|navbar|navigation|drawer)(?:$|[-_\s])/i.test((at.getAttribute('class') ?? '') + ' ' + at.id))) menu = true;
      }
      return menu ? 'seccion' : undefined;
    };
    for (const el of Array.from(nodes).slice(0, limit)) {
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') ?? '';
      const inputType = el instanceof HTMLInputElement ? el.type : '';
      const label = (el.getAttribute('aria-label') ?? (tag === 'a' ? el.textContent : '') ?? '').trim().toLowerCase();
      let visibility: ObservedControl['visibility'] = 'not_evaluable';
      try {
        const style = getComputedStyle(el);
        visibility = el.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none'
          ? 'visible' : 'hidden';
      } catch { /* remain not_evaluable */ }
      // Structural selectors do not contain untrusted attribute values. No stability promise.
      const path: string[] = [];
      let ancestor: Element | null = el;
      while (ancestor && path.length < 24) {
        const name = ancestor.tagName.toLowerCase();
        if (!['html', 'body', 'main', 'div', 'section', 'article', 'header', 'footer', 'nav', 'aside',
          'ul', 'ol', 'li', 'span', 'p', 'form', 'fieldset', 'label', 'a', 'button', 'input',
          'select', 'textarea', 'dialog', 'table', 'tbody', 'tr', 'td', 'details', 'summary'].includes(name)) break;
        let ordinal = 1;
        for (let previous = ancestor.previousElementSibling; previous; previous = previous.previousElementSibling) {
          if (previous.tagName === ancestor.tagName) ordinal++;
        }
        path.unshift(`${name}:nth-of-type(${ordinal})`);
        ancestor = ancestor.parentElement;
      }
      const owner = el instanceof HTMLInputElement || el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement || el instanceof HTMLButtonElement ? el.form : null;
      const formIndex = owner ? forms.indexOf(owner) : -1;
      const control: ObservedControl = { index: controls.length,
        tag: ['a', 'button', 'input', 'select', 'textarea', 'form', 'dialog'].includes(tag) ? tag : 'aria_element',
        visibility, disabled: el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true',
        required_in_dom: el.hasAttribute('required'), selector_candidates: path.length ? [path.join(' > ')] : [],
        selector_stability: 'unverified', ...(roles.has(role) ? { role } : {}),
        ...(types.has(inputType) ? { input_type: inputType } : {}),
        ...(formIndex >= 0 ? { form_index: formIndex } : {}), ...(labels.has(label) ? { label } : {}) };
      controls.push(control);
      if (!(el instanceof HTMLAnchorElement)) continue;
      const inMenu = el.closest('nav,aside,[role="navigation"],[role="menu"],[role="menubar"]') !== null;
      const acts = control.disabled || role === 'button' || el.hasAttribute('onclick') || el.hasAttribute('ping') || el.hasAttribute('target') ||
        el.closest('form,[inert]') !== null;
      // A folded submenu hides its sections, and they can still be chosen.
      // The rows of a data table lead to records, and their text may be the name of a person.
      const row = !inMenu && !menuOf(el) && el.closest('table:has(th),[role="table"],[role="grid"],[role="row"]') !== null;
      const place: ObservedLinkPlace | undefined = acts || row ? undefined : visibility !== 'visible' ? inMenu || menuOf(el) ? 'menu_plegado' : undefined
        : inMenu ? 'menu' : el.closest('main,[role="main"]') ? 'contenido' : 'pagina';
      const hash = el.getAttribute('href')?.includes('#') ? el.hash : '';
      links.push({ href: el.href, control_index: control.index, row, account: accountOf(el), part: partOf(el), menu: menuOf(el) && !control.disabled && el.closest('[inert]') === null,
        // A link to a part of this same page leads nowhere new.
        hash: hash.length > 1 && document.getElementById(hash.slice(1)) ? '' : el.getAttribute('href')?.trim() === '#' ? '#' : hash,
        download: el.hasAttribute('download'),
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
        name: {
          names: [el, ...Array.from(el.querySelectorAll('[aria-label],[title],[alt]'))].flatMap(node =>
            [node.getAttribute('aria-label'), node.getAttribute('title'), node.getAttribute('alt')])
            .concat(el.textContent, (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
              .map(id => document.getElementById(id)?.textContent ?? '').join(' '))
            .map(text => (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)).filter(Boolean),
          icons: [
            ...Array.from(el.querySelectorAll('i,svg,use,img,[class*="icon" i],[class*="fa-"],[class*="bi-"]')).flatMap(node => [
              node.getAttribute('class'), node.getAttribute('data-icon'), node.getAttribute('data-lucide'), node.getAttribute('data-feather'),
              (node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? node.getAttribute('src') ?? '').replace(/^data:.*|[?].*$/s, '').split(/[/#]/).pop()]),
            // The link's own classes usually describe layout, so only a clearly destructive one counts.
            ...Array.from(el.classList).filter(name => /delete|remove|trash|destroy|borrar|eliminar/i.test(name)),
          ].filter(Boolean).join(' ').slice(0, 600),
          ...(el.hasAttribute('data-action') ? { behavior: (el.getAttribute('data-action') ?? '').slice(0, 200) } : {}),
          unclear: /(?:^|[-_\s])(?:danger|destructive)(?:$|[-_\s])/i.test(el.getAttribute('class') ?? '') || role === 'button' ||
            el.getAttributeNames().some(attribute =>
              /^(?:on|hx-|ng-click|x-on|v-on|@|jsaction|data-(?:method|confirm|remote|ajax|dismiss|turbo-(?:method|confirm|stream)))/i.test(attribute)),
        },
        navigation: visibility !== 'visible' || control.disabled || el.closest('form,[hidden],[inert],[aria-hidden="true"]') ||
          role === 'button' || el.hasAttribute('onclick') || el.hasAttribute('ping') || el.hasAttribute('target') ? 0
          : el.closest('nav,[role="navigation"],[role="menu"],[role="menubar"]') ? 2
          : el.closest('main,[role="main"]') ? 1 : 0,
        ...(place ? { place } : {}),
        ...(control.label ? { label: control.label } : {}) });
    }
    const ITEM = 'li,[role="menuitem"],[role="treeitem"]';
    const CODE = /^(?:on(?:click|mousedown|pointerdown|keydown)$|\(click\)|@click|ng-click|x-on:click|v-on:click|jsaction|hx-|routerlink|ng-reflect-router-link|data-(?:href|url|route|target|toggle|bs-toggle)$)/i;
    const pointer = (node: Element | null) => { try { return node !== null && getComputedStyle(node).cursor === 'pointer'; } catch { return false; } };
    const recorded = new Set<Element>();
    const items: Array<{ name: string; account: boolean; kind: UnopenedMenuItem['kind'] }> = [];
    let unopened = 0;
    let outside = 0;
    const all = document.body ? document.body.querySelectorAll('*') : [];
    for (const el of Array.from(all).slice(0, 20_000)) {
      const role = el.getAttribute('role') ?? '';
      const tag = el.tagName.toLowerCase();
      if (['input', 'select', 'textarea', 'option', 'label', 'svg', 'path', 'script', 'style'].includes(tag)) continue;
      const href = tag === 'a' ? el.getAttribute('href')?.trim() : undefined;
      if (href !== undefined && !/^javascript:/i.test(href)) continue; // The rest of the links are decided by their address.
      const inMenu = menuOf(el);
      const block = !inMenu ? false : pointer(el) && (tag === 'li' || (!pointer(el.parentElement) && el.querySelector('li') === null));
      if (tag !== 'a' && tag !== 'button' && tag !== 'summary' && !['button', 'link', 'menuitem', 'treeitem', 'tab'].includes(role) &&
        !el.getAttributeNames().some(name => CODE.test(name)) && !block) continue;
      if (menus.has(el) || el.matches(':disabled,[aria-disabled="true"]') || el.closest('[inert]')) continue;
      // The wrapper of a normal link is not another element.
      const own = el.matches(ITEM) ? Array.from(el.querySelectorAll('a[href]')).some(link => link.closest(ITEM) === el) : el.querySelector('a[href]') !== null;
      if (own || el.closest('a[href]:not([href^="javascript:" i])')) continue;
      let repeated = false;
      for (let at = el.parentElement; at && !repeated; at = at.parentElement) repeated = recorded.has(at) && (at.closest(ITEM) ?? at) === (el.closest(ITEM) ?? at);
      if (repeated) continue;
      if (!inMenu) {
        if (el.closest('form') === null && el.getClientRects().length > 0) { recorded.add(el); outside++; }
        continue;
      }
      recorded.add(el);
      unopened++;
      if (items.length >= 200) continue;
      // Without the text of the submenu that it contains.
      const text = (node: Node): string => node instanceof Element && node !== el && node.matches('ul,ol,[role="menu"],[role="group"],script,style,svg') ? ''
        : node.nodeType === Node.TEXT_NODE ? (node.textContent ?? '') + ' ' : Array.from(node.childNodes).map(text).join('');
      const label = text(el).replace(/\s+/g, ' ').trim() || (el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '').replace(/\s+/g, ' ').trim();
      const folds = tag === 'summary' || [el, ...Array.from(el.children)].some(node => node.hasAttribute('aria-expanded') || node.hasAttribute('aria-haspopup')) ||
        (el.matches(ITEM) && el.querySelector('ul,ol,[role="menu"],[role="group"]') !== null);
      items.push({ name: partOf(el) === 'rastro' ? '' : label.slice(0, 120), account: accountOf(el), kind: folds ? 'desplegable' : 'sin_direccion' });
    }
    // Some systems answer 200 and say it on the page. The whole title has to say it: "Accesos denegados" can be a report.
    const DENIED = /^(?:error )?(?:403 )?(?:permisos? insuficientes?|sin permisos?(?: suficientes?)?|(?:acceso|permiso) (?:denegado|restringido|no autorizado)|no autorizado|(?:usted )?no (?:tienes?|cuentas? con) (?:los )?(?:permisos?|acceso|autorizacion)(?: (?:suficientes?|necesarios?))?(?: (?:para|a) .{1,80})?|access denied|permission denied|forbidden|(?:insufficient|not enough) permissions?|(?:you are )?not authorized|unauthorized|you (?:do not|don t) have (?:permission|access)(?: to .{1,80})?)$/;
    const denied = Array.from(document.querySelectorAll('h1,h2,h3,h4,[role="heading"],[role="alert"]')).some(el => !menuOf(el) && el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden' && el.closest('dialog,[role="dialog"]') === null &&
      DENIED.test((el.textContent ?? '').slice(0, 300).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z\d]+/).filter(Boolean).join(' ')));
    return { controls, links, denied, unopened: { items, total: unopened, menu_found: menus.size > 0, outside_menu: outside },
      menus: Math.min(limit, document.querySelectorAll('nav,[role="navigation"],[role="menu"],[role="menubar"]').length),
      headings: Math.min(limit, document.querySelectorAll('h1,h2,h3,h4,h5,h6').length),
      forms: forms.map((form, index): ObservedView['forms'][number] => ({ index,
        field_indices: controls.filter(c => c.form_index === index && ['input', 'select', 'textarea'].includes(c.tag)).map(c => c.index),
        submit_indices: controls.filter(c => c.form_index === index &&
          (c.input_type === 'submit' || (c.tag === 'button' && (nodes[c.index] as HTMLButtonElement).type === 'submit'))).map(c => c.index),
        method: ['get', 'post'].includes(form.method) ? form.method as 'get' | 'post' : 'other' })),
      script_dependent: !!document.querySelector('script, #skeleton, .skeleton, [aria-busy="true"], [data-skeleton]'),
      truncated: nodes.length > limit || document.forms.length > limit,
    };
  }, limit);
}
