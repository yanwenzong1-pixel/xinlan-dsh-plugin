window.__ModuleLoader__.load({
  id: '@dsh-external/dsh-workspace-quick-icons',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var TONE_URL = 'https://ir.stellarmistway.com/IRAI/t-one/';
    var MONITOR_PANEL_ID = 'auto-code-monitor';
    var MONITOR_LABEL = '自动编程监控面板';
    var MAX_SLOTS = 8;
    var STYLE_ID = 'dsh-ws-quick-style';
    var GROUP_ID = 'dsh-ws-quick-group';
    var MENU_ID = 'dsh-ws-quick-menu';
    var ACTIVE_CLASS = 'dsh-ws-quick-active';

    var ICON_TONE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/></svg>';
    var ICON_MONITOR = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 8l-4 4l4 4"/><path d="M16 8l4 4l-4 4"/><path d="M13 6l-2 12"/></svg>';
    var ICON_MORE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true"><circle cx="6" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18" cy="12" r="1.5"/></svg>';

    var CSS = [
      '#' + GROUP_ID + '{flex:0 0 auto;display:flex;align-items:center;gap:2px;flex-wrap:nowrap;min-width:0;white-space:nowrap}',
      '.' + GROUP_ID + '-btn{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:transparent;color:inherit;cursor:pointer}',
      '.' + GROUP_ID + '-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.14))}',
      '.' + GROUP_ID + '-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.' + GROUP_ID + '-btn[data-active="true"]{color:var(--dsw-alias-brand-primary)}',
      '[class*="sectionHeader"] > [class*="searchSlot"]{min-width:28px}',
      '.' + ACTIVE_CLASS + ' nav button[aria-label="' + MONITOR_LABEL + '"]{display:none!important}',
      '#' + MENU_ID + '{position:fixed;z-index:10000;min-width:196px;max-width:280px;padding:4px;border-radius:10px;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));border:1px solid var(--dsw-alias-border-l1);box-shadow:0 8px 24px rgba(0,0,0,.18);box-sizing:border-box}',
      '#' + MENU_ID + '[hidden]{display:none}',
      '#' + MENU_ID + ' .dsh-ws-quick-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:7px 10px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.3;text-align:left;cursor:pointer;white-space:nowrap}',
      '#' + MENU_ID + ' .dsh-ws-quick-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}',
      '#' + MENU_ID + ' .dsh-ws-quick-menu-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '#' + MENU_ID + ' .dsh-ws-quick-menu-item svg{flex:0 0 auto}',
    ].join('\n');

    /**
     * Locate the workspace browser header: the sectionHeader that owns the
     * session-search slot. Class names are CSS-module hashed (prefix changes
     * between builds), so match on the stable local suffix.
     */
    function findHeader() {
      var buttons = Array.prototype.slice.call(
        document.querySelectorAll('button[aria-label*="搜索"], button[aria-label*="Search"]'),
      );
      var fallback = null;
      for (var i = 0; i < buttons.length; i += 1) {
        var button = buttons[i];
        var slot = button.closest('[class*="searchSlot"]');
        if (!slot || !slot.parentElement) continue;
        var header = slot.parentElement;
        var cls = String(header.getAttribute('class') || '');
        if (cls.indexOf('sectionHeader') !== -1) return { header: header, slot: slot, searchBtn: button };
        if (fallback === null) fallback = { header: header, slot: slot, searchBtn: button };
      }
      return fallback;
    }

    function makeButton(id, label, iconHtml, extraClass) {
      var btn = document.createElement('button');
      btn.id = id;
      btn.type = 'button';
      btn.className = GROUP_ID + '-btn' + (extraClass ? ' ' + extraClass : '');
      btn.setAttribute('aria-label', label);
      btn.title = label;
      btn.innerHTML = iconHtml;
      return btn;
    }

    function apply(ctx) {
      var layout = null;
      try {
        layout = typeof ctx.get === 'function' ? ctx.get('layout') : ctx.layout;
      } catch (err) {
        layout = null;
      }

      function start() {
        if (typeof document === 'undefined') return undefined;

        var style = document.getElementById(STYLE_ID);
        if (style === null) {
          style = document.createElement('style');
          style.id = STYLE_ID;
          style.textContent = CSS;
          (document.head || document.documentElement).appendChild(style);
        }

        var group = null;
        var toneBtn = null;
        var monitorBtn = null;
        var moreBtn = null;
        var menu = null;
        var header = null;
        var slot = null;
        var searchBtn = null;
        var timer = 0;
        var lastSig = '';
        var menuSig = '';
        var panelUnsub = null;
        var mo = null;
        var attrMo = null;
        var ro = null;

        function labelOf(host) {
          return host ? host.querySelector('[class*="sectionLabel"]') : null;
        }

        function closeMenu() {
          if (!menu) return;
          menu.hidden = true;
          if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
        }

        function buildMenu(hiddenItems) {
          if (!menu) return;
          var sig = hiddenItems.map(function (item) { return item.label; }).join('|');
          if (sig === menuSig) return;
          menuSig = sig;
          closeMenu();
          while (menu.firstChild) menu.removeChild(menu.firstChild);
          hiddenItems.forEach(function (item) {
            var row = document.createElement('button');
            row.type = 'button';
            row.className = 'dsh-ws-quick-menu-item';
            row.setAttribute('role', 'menuitem');
            var svg = item.el.querySelector('svg');
            if (svg) {
              var clone = svg.cloneNode(true);
              clone.setAttribute('width', '16');
              clone.setAttribute('height', '16');
              row.appendChild(clone);
            }
            var text = document.createElement('span');
            text.textContent = item.label;
            row.appendChild(text);
            row.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              closeMenu();
              try {
                item.el.click();
              } catch (err) {
                console.warn('[dsh-ws-quick-icons] 打开快捷入口失败:', err);
              }
            });
            menu.appendChild(row);
          });
          menu.hidden = true;
        }

        function openMenu() {
          if (!menu || !moreBtn || menu.children.length === 0) return;
          menu.hidden = false;
          menu.style.left = '-9999px';
          menu.style.top = '0px';
          var btnRect = moreBtn.getBoundingClientRect();
          var menuRect = menu.getBoundingClientRect();
          var vw = window.innerWidth || document.documentElement.clientWidth || 0;
          var vh = window.innerHeight || document.documentElement.clientHeight || 0;
          var left = Math.min(btnRect.left, Math.max(8, vw - menuRect.width - 8));
          var top = btnRect.bottom + 6;
          if (top + menuRect.height + 8 > vh) top = Math.max(8, btnRect.top - menuRect.height - 6);
          menu.style.left = Math.max(8, left) + 'px';
          menu.style.top = top + 'px';
          moreBtn.setAttribute('aria-expanded', 'true');
        }

        function toggleMenu(ev) {
          if (ev) {
            ev.preventDefault();
            ev.stopPropagation();
          }
          if (menu && !menu.hidden) closeMenu();
          else openMenu();
        }

        function updateActive() {
          if (!monitorBtn) return;
          var active = false;
          try {
            var info = layout && layout.panelInfo ? layout.panelInfo.getSnapshot() : null;
            active = !!(info && info.activePanelId === MONITOR_PANEL_ID);
          } catch (err) {
            active = false;
          }
          monitorBtn.setAttribute('data-active', active ? 'true' : 'false');
          monitorBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
        }

        function currentItems() {
          var items = [];
          var sticky = document.getElementById('xllh-sticky-toggle');
          if (sticky) items.push({ el: sticky, label: '便签' });
          var live = document.getElementById('xllh-live-toggle');
          if (live) items.push({ el: live, label: '实时持仓' });
          if (toneBtn) items.push({ el: toneBtn, label: 'T-one' });
          if (monitorBtn) items.push({ el: monitorBtn, label: MONITOR_LABEL });
          return items;
        }

        function ensureNodes() {
          if (!document.body) return;
          if (group === null || !group.isConnected) {
            group = document.getElementById(GROUP_ID);
            if (group === null) {
              group = document.createElement('div');
              group.id = GROUP_ID;
              group.className = GROUP_ID;
              group.setAttribute('role', 'group');
              group.setAttribute('aria-label', '工作区快捷入口');
            }
          }
          toneBtn = document.getElementById('dsh-ws-quick-tone');
          if (toneBtn === null) {
            toneBtn = makeButton('dsh-ws-quick-tone', 'T-one', ICON_TONE);
            toneBtn.title = 'T-one 当日买入（新标签页打开公网页）';
            toneBtn.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              window.open(TONE_URL, '_blank', 'noopener,noreferrer');
            });
          }
          monitorBtn = document.getElementById('dsh-ws-quick-monitor');
          if (monitorBtn === null) {
            monitorBtn = makeButton('dsh-ws-quick-monitor', MONITOR_LABEL, ICON_MONITOR);
            monitorBtn.setAttribute('aria-pressed', 'false');
            monitorBtn.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              try {
                var current = typeof ctx.get === 'function' ? ctx.get('layout') : ctx.layout;
                if (current && typeof current.selectPanel === 'function') current.selectPanel(MONITOR_PANEL_ID);
                else console.warn('[dsh-ws-quick-icons] layout 服务不可用，无法打开自动编程监控面板');
              } catch (err) {
                console.warn('[dsh-ws-quick-icons] 打开自动编程监控面板失败:', err);
              }
            });
          }
          moreBtn = document.getElementById('dsh-ws-quick-more');
          if (moreBtn === null) {
            moreBtn = makeButton('dsh-ws-quick-more', '更多', ICON_MORE, 'dsh-ws-quick-more');
            moreBtn.setAttribute('aria-haspopup', 'menu');
            moreBtn.setAttribute('aria-expanded', 'false');
            moreBtn.addEventListener('click', toggleMenu);
          }
          if (menu === null || !menu.isConnected) {
            menu = document.getElementById(MENU_ID);
            if (menu === null) {
              menu = document.createElement('div');
              menu.id = MENU_ID;
              menu.setAttribute('role', 'menu');
              menu.setAttribute('aria-label', '更多快捷入口');
              menu.hidden = true;
              document.body.appendChild(menu);
            }
          }
        }

        function relayout(items) {
          if (!header || !group || !group.isConnected) return;
          var label = labelOf(header);
          var all = items.map(function (item) { return item.el; });

          var slotWidth = slot ? slot.getBoundingClientRect().width : 0;
          var expanded = slotWidth > 44;
          var cap = Math.min(MAX_SLOTS, all.length);

          function applyState(visibleCount, labelVisible) {
            all.forEach(function (el, idx) {
              el.style.display = idx < visibleCount ? '' : 'none';
            });
            if (label) label.style.display = labelVisible ? '' : 'none';
            var overflow = visibleCount < all.length;
            moreBtn.style.display = overflow ? '' : 'none';
            if (overflow) buildMenu(items.slice(visibleCount));
            else {
              menuSig = '';
              if (menu && !menu.hidden) closeMenu();
              while (menu && menu.firstChild) menu.removeChild(menu.firstChild);
            }
          }

          function fits() {
            var cs = window.getComputedStyle(header);
            var inner = header.clientWidth
              - (parseFloat(cs.paddingLeft) || 0)
              - (parseFloat(cs.paddingRight) || 0);
            var gap = parseFloat(cs.columnGap || cs.gap || '0') || 0;
            var kids = Array.prototype.slice.call(header.children).filter(function (el) {
              return el !== menu && window.getComputedStyle(el).display !== 'none';
            });
            var total = 0;
            kids.forEach(function (el) { total += el.getBoundingClientRect().width; });
            total += gap * Math.max(0, kids.length - 1);
            return total <= inner + 1;
          }

          moreBtn.style.display = 'none';
          if (expanded) {
            // Search is open: keep the group compact, the shell already hides the label.
            applyState(cap, false);
            return;
          }
          applyState(cap, true);
          if (!fits()) {
            applyState(cap, false);
            var vc = cap;
            while (!fits() && vc > 1) {
              vc -= 1;
              applyState(vc, false);
            }
          }
        }

        function reconcile() {
          ensureNodes();
          var found = (header && header.isConnected && slot && slot.isConnected)
            ? { header: header, slot: slot, searchBtn: searchBtn || document.querySelector('button[aria-label*="搜索"], button[aria-label*="Search"]') }
            : findHeader();
          if (found === null) {
            if (group && group.isConnected) group.style.display = 'none';
            return;
          }
          if (found.header !== header || found.slot !== slot) {
            header = found.header;
            slot = found.slot;
            searchBtn = found.searchBtn;
            if (attrMo) {
              attrMo.disconnect();
              attrMo.observe(header, { attributes: true, subtree: true, attributeFilter: ['class', 'style', 'aria-expanded'] });
            }
            if (ro && header) {
              ro.disconnect();
              ro.observe(header);
            }
          }
          header.classList.add('dsh-ws-quick-host');
          if (group.parentElement !== header || group.nextElementSibling !== slot) {
            header.insertBefore(group, slot);
          }
          if (searchBtn) {
            var color = window.getComputedStyle(searchBtn).color;
            if (color) group.style.color = color;
          }
          var items = currentItems();
          var desired = items.map(function (item) { return item.el; });
          desired.push(moreBtn);
          var current = Array.prototype.slice.call(group.children);
          var same = current.length === desired.length && desired.every(function (el, idx) { return current[idx] === el; });
          if (!same) desired.forEach(function (el) { group.appendChild(el); });
          if (!document.documentElement.classList.contains(ACTIVE_CLASS)) {
            document.documentElement.classList.add(ACTIVE_CLASS);
          }
          group.style.display = '';
          var labelNow = labelOf(header);
          var sig = [
            header.clientWidth,
            slot ? Math.round(slot.getBoundingClientRect().width) : 0,
            items.length,
            document.getElementById('xllh-sticky-toggle') ? 1 : 0,
            document.getElementById('xllh-live-toggle') ? 1 : 0,
            labelNow ? (labelNow.style.display === 'none' ? '0' : '1') : '-',
          ].join('|');
          if (sig !== lastSig) {
            relayout(items);
            lastSig = [
              header.clientWidth,
              slot ? Math.round(slot.getBoundingClientRect().width) : 0,
              items.length,
              document.getElementById('xllh-sticky-toggle') ? 1 : 0,
              document.getElementById('xllh-live-toggle') ? 1 : 0,
              labelOf(header) ? (labelOf(header).style.display === 'none' ? '0' : '1') : '-',
            ].join('|');
          }
          updateActive();
        }

        function schedule() {
          if (timer) return;
          timer = window.setTimeout(function () {
            timer = 0;
            try {
              reconcile();
            } catch (err) {
              console.warn('[dsh-ws-quick-icons] 布局刷新失败:', err);
            }
          }, 120);
        }

        function onDocPointerDown(ev) {
          if (!menu || menu.hidden) return;
          var target = ev.target;
          if (target instanceof Node && (menu.contains(target) || (moreBtn && moreBtn.contains(target)))) return;
          closeMenu();
        }
        function onDocKeyDown(ev) {
          if (ev.key === 'Escape') closeMenu();
        }
        function onScroll(ev) {
          if (!menu || menu.hidden) return;
          if (ev.target instanceof Node && menu.contains(ev.target)) return;
          closeMenu();
        }
        function onResize() {
          closeMenu();
          schedule();
        }

        mo = new MutationObserver(function () { schedule(); });
        mo.observe(document.body, { childList: true, subtree: true });
        attrMo = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i += 1) {
            var target = mutations[i].target;
            if (group && target instanceof Node && group.contains(target)) continue;
            if (target instanceof Element && target.closest && target.closest('[class*="sectionLabel"]')) continue;
            schedule();
            return;
          }
        });
        ro = typeof ResizeObserver === 'function' ? new ResizeObserver(function () { schedule(); }) : null;
        document.addEventListener('pointerdown', onDocPointerDown, true);
        document.addEventListener('keydown', onDocKeyDown, true);
        window.addEventListener('scroll', onScroll, true);
        window.addEventListener('resize', onResize);
        if (layout && layout.panelInfo && typeof layout.panelInfo.subscribe === 'function') {
          try {
            panelUnsub = layout.panelInfo.subscribe(updateActive);
          } catch (err) {
            panelUnsub = null;
          }
        }
        schedule();

        return function cleanup() {
          if (timer) {
            window.clearTimeout(timer);
            timer = 0;
          }
          if (mo) mo.disconnect();
          if (attrMo) attrMo.disconnect();
          if (ro) ro.disconnect();
          if (panelUnsub) {
            try { panelUnsub(); } catch (err) { /* ignore */ }
            panelUnsub = null;
          }
          document.removeEventListener('pointerdown', onDocPointerDown, true);
          document.removeEventListener('keydown', onDocKeyDown, true);
          window.removeEventListener('scroll', onScroll, true);
          window.removeEventListener('resize', onResize);
          document.documentElement.classList.remove(ACTIVE_CLASS);
          var found = findHeader();
          if (found) {
            var label = labelOf(found.header);
            if (label) label.style.display = '';
            var sticky = document.getElementById('xllh-sticky-toggle');
            if (sticky && group && sticky.parentElement === group) found.header.insertBefore(sticky, found.slot);
            var live = document.getElementById('xllh-live-toggle');
            if (live && group && live.parentElement === group) found.header.insertBefore(live, found.slot);
          }
          if (group && group.parentElement) group.parentElement.removeChild(group);
          if (menu && menu.parentElement) menu.parentElement.removeChild(menu);
          var head = document.getElementById(STYLE_ID);
          if (head && head.parentElement) head.parentElement.removeChild(head);
          group = null;
          toneBtn = null;
          monitorBtn = null;
          moreBtn = null;
          menu = null;
          header = null;
          slot = null;
          searchBtn = null;
        };
      }

      ctx.effect(function () {
        if (typeof document === 'undefined') return undefined;
        var cleanup = null;
        function onReady() {
          cleanup = start();
        }
        if (document.body) cleanup = start();
        else document.addEventListener('DOMContentLoaded', onReady, { once: true });
        return function () {
          document.removeEventListener('DOMContentLoaded', onReady);
          if (typeof cleanup === 'function') cleanup();
          cleanup = null;
        };
      }, 'dsh-workspace-quick-icons');
    }

    var inject = ['layout'];
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
