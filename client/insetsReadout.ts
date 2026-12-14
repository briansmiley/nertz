// TEMPORARY (SMI-522 diagnosis, remove before merge): with `?insets` in the address, a line at the top says what the
// browser reports about the window, the screen and the notch, so a real iPhone can tell us what Chrome and Safari say.
export function insetsReadout(): void {
  if (!new URLSearchParams(location.search).has('insets')) return;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  const out = document.createElement('div');
  out.style.cssText = 'position:fixed;left:50%;top:0;transform:translateX(-50%);z-index:99999;background:#000c;color:#fff;font:10px/1.3 ui-monospace,monospace;padding:4px 8px;border-radius:0 0 6px 6px;pointer-events:none;white-space:pre;text-align:left';
  document.body.append(probe, out);
  const show = () => {
    const c = getComputedStyle(probe);
    const px = (v: string) => Math.round(parseFloat(v) || 0);
    const vv = window.visualViewport;
    const root = document.getElementById('root')?.firstElementChild?.getBoundingClientRect();
    const angle = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation;
    out.textContent =
      `inner ${innerWidth}×${innerHeight}  client ${document.documentElement.clientWidth}×${document.documentElement.clientHeight}  screen ${screen.width}×${screen.height}  angle ${angle}\n` +
      `inset L${px(c.paddingLeft)} R${px(c.paddingRight)} T${px(c.paddingTop)} B${px(c.paddingBottom)}  scroll ${Math.round(scrollX)},${Math.round(scrollY)}  vv ${vv ? `${Math.round(vv.offsetLeft)},${Math.round(vv.offsetTop)} ${Math.round(vv.width)}×${Math.round(vv.height)} @${vv.scale}` : '-'}  root x${root ? Math.round(root.left) : '-'} w${root ? Math.round(root.width) : '-'}`;
  };
  show();
  for (const e of ['resize', 'orientationchange', 'scroll']) addEventListener(e, () => { show(); setTimeout(show, 400); });
  window.visualViewport?.addEventListener('resize', show);
}
