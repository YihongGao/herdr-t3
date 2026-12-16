// This machine's CPU, GPU, RAM and disk (macOS and Windows), a row over the sidebar's footer; a press opens the numbers behind it above the row.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, theme, props, settings, window, layout, exec, run, openOverlay, setShared, appHome, readTextFile, writeTextFile } from "herdr";
import { tip, glow } from "./tip.js";
import { stopsInit, stopsEnd, stop, focusRoot } from "./focus.js";
import { opener, popupOpen } from "./trigger.js";
import { tint } from "./button.js";
import { alpha } from "./color.js";
import { closedKey } from "./store.js";
import { SAMPLE, SUPPORTED, MAX_LINES, heading, helperLaunch, parseUsage, parseWindows, settle, items, details } from "./usage.js";

const EVERY = 3000;
const CLOSED = closedKey("t3-system", "usage");
// The last sample, for every copy of this module: the row reads it, the card shows it. Not shared state, which draws every mod again.
const live = { usage: /** @type {ReturnType<typeof parseUsage> | null} */ (null), fails: 0 };
const zoomOf = () => Number(settings()?.zoom) || 1;
const colorOf = (t, tone, plain) => tone === "full" ? t.ansi1 : tone === "warn" ? t.ansi3 : plain;

const CARD_W = 240, LINE = 22, CARD_PAD = 12;
const GAP = 6;
// On a platform with nothing to read the block is hidden; the layout file coming back (an update) shows it again, so look again now and then.
const AWAY = 10000;
// Windows: starts of the helper are at least this far apart.
const RETRY = 10000;
// Below this a cell has no room for its name and `100%`.
const CELL_MIN = 50;

// `sidebar` in the layout is hidden: nobody sees the row.
const hiddenIn = (node, id) => node?.id === id ? Boolean(node.hidden) : (node?.children ?? []).some((c) => hiddenIn(c, id));

export default class System extends View {
  init(_props, cx) {
    this.hot = null;
    this.seen = undefined;
    this.width = null;
    if (props()?.overlay) {
      this.keys = cx.focus_handle();
      this.keys.focus();
      cx.timer.every(500, (cx) => this.follow(cx));
      return;
    }
    const platform = window()?.platform;
    if (platform && !SUPPORTED.includes(platform)) {
      this.off = true;
      this.away();
      cx.timer.every(AWAY, () => this.away());
      return;
    }
    stopsInit(this, cx);
    if (checking()) return;
    this.sample(cx);
    cx.timer.every(EVERY, (cx) => this.sample(cx));
  }

  // Nothing to read here: the row takes no room and runs nothing.
  away() {
    const id = props()?.block;
    if (id && !hiddenIn(layout(), id)) run("layout.hide", { id });
  }

  close() {
    if (props()?.overlay) setShared(CLOSED, Date.now());
    else if (!this.off) stopsEnd(this);
  }

  // Draws again only when what it shows changed.
  follow(cx) {
    const text = JSON.stringify(props()?.overlay ? details(live.usage) : items(live.usage));
    if (text === this.seen) return;
    this.seen = text;
    cx.notify();
  }

  sample(cx) {
    const w = window();
    if (this.busy || !w?.visible || hiddenIn(layout(), "sidebar")) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      let next = null;
      try {
        next = w.platform === "windows" ? await this.fromHelper() : parseUsage((await exec("/bin/sh", ["-c", SAMPLE], { timeout: 10000 })).stdout);
      } catch { /* a failed sample: settle counts it */ }
      Object.assign(live, settle(live.usage, next ?? parseUsage(""), live.fails));
      this.busy = false;
      this.follow(cx);
    });
  }

  // Windows reads a file a helper keeps fresh, and keeps the helper alive by touching its lease. If the file is missing or old, starts it.
  async fromHelper() {
    const dir = `${appHome()}/data/t3-system`;
    await this.lease(`${dir}/lease`);
    const usage = parseWindows(await readTextFile(`${dir}/usage.json`), Date.now());
    // Each start that brings nothing doubles the wait, up to 32 times: a helper that can't run (a policy that blocks scripts)
    // isn't paid for every 10 s.
    if (usage) this.tries = 0;
    else if (!checking() && Date.now() - (this.started ?? -Infinity) >= RETRY * 2 ** (this.tries ?? 0)) {
      if (this.started != null) this.tries = Math.min((this.tries ?? 0) + 1, 5);
      this.started = Date.now();
      // The helper holds a mutex, so a second Herdr window starting one too is harmless.
      await exec("powershell.exe", helperLaunch(`${appHome()}/mods/t3-system/usage-windows.ps1`, dir), { timeout: 20000 });
    }
    return usage;
  }

  // Another window may have just done it, or write between our read and write: either way the lease is fresh.
  async lease(path) {
    try {
      const was = await readTextFile(path), now = Date.now();
      if (was != null && now - Number(was) < EVERY / 2) return;
      await writeTextFile(path, String(now), was);
    } catch { /* a stale snapshot: someone else wrote */ }
  }

  render() { return this.off ? div() : props()?.overlay ? this.card(theme()) : this.row(theme()); }

  row(t) {
    const list = items(live.usage), open = popupOpen(this, "usage", CLOSED);
    const cell = this.width == null ? CELL_MIN : (this.width - GAP * (list.length - 1)) / list.length;
    const el = h_flex().id("usage").h(32).px(8).gap(GAP).rounded(8).items_center()
      .when(open || this.hot === "usage", (e) => e.bg(tint(t, "chrome", open)))
      .role("button").accessibility_label(`System usage: ${list.map((i) => `${i.name} ${i.percent == null ? "unknown" : `${i.percent}%`}`).join(", ")}`)
      .on_hover(glow(this, "usage"))
      .children(list.map(({ id, name, percent, tone }) => v_flex().id(`usage-${id}`).flex_1().min_w(0).gap(4)
        .child(h_flex().justify_between().items_center().line_height(1)
          .child(div().text_size(10).text_color(colorOf(t, tone, t.muted)).child(name))
          .child(div().text_size(11).text_color(colorOf(t, tone, t.foreground)).child(percent == null ? "–" : cell < CELL_MIN ? String(percent) : `${percent}%`)))
        .child(div().h(3).w_full().rounded_full().overflow_hidden().bg(alpha(t.foreground, "14"))
          .child(div().h_full().w(`${percent ?? 0}%`).rounded_full().bg(colorOf(t, tone, t.dim))))));
    return focusRoot(this, div().size_full().bg(t.chrome).px(8).pt(4)
      .child(tip(this, t, "usage", "System usage", stop(this, t, "usage", opener(this, { id: "usage", closed: CLOSED, onOpen: (b) => this.open(b) })(el), 8), { off: open }))
      .child(div().id("usage-measure").absolute().left(16).right(16).h(0).on_size_change((size, cx) => {
        const w = size.width / zoomOf();
        if (w !== this.width) { this.width = w; cx.notify(); }
      })));
  }

  // Above the row, left edges together. Opened by keys there's no press to hang it on: the app's place.
  open(b) {
    const z = zoomOf(), height = CARD_PAD * 2 + 2 + LINE * (MAX_LINES[window()?.platform] + 1);
    openOverlay({ mod: "t3-system", kind: "popup", frame: "none", width: CARD_W, height, ...(b ? { at: { x: b.x, y: b.y - (height + 4) * z } } : {}) });
  }

  card(t) {
    return v_flex().size_full().justify_end().track_focus(this.keys)
      .child(v_flex().id("usage-card").w_full().p(CARD_PAD).rounded(8).border(1).border_color(t.border).bg(t.popover).text_size(12)
        .child(h_flex().h(LINE).items_center().font_medium().text_color(t.foreground).child(heading(window()?.platform)))
        .children(details(live.usage).map(([name, value, tone]) => h_flex().h(LINE).items_center().justify_between().gap(8)
          .child(div().flex_none().text_color(t.muted).child(name))
          .child(div().text_color(colorOf(t, tone, t.foreground)).child(value)))));
  }
}
