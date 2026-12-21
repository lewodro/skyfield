import { clamp } from './noise.js';

/*
 * Input for desktop and touch. Keyboard/mouse feed the same control packet as
 * the virtual joystick and flight buttons, so gameplay code stays unaware of
 * the device.
 */
export class Input {
  constructor({ canvas, stick, knob, flyButton, diveButton }) {
    this.canvas = canvas;
    this.stick = stick;
    this.knob = knob;
    this.flyButton = flyButton;
    this.diveButton = diveButton;
    this.keys = new Set();
    this.justPressed = new Set();
    this.enabled = false;
    this.lookHandler = null;
    this.zoomHandler = null;
    this.dragging = false;
    this.dragId = null;
    this.lastX = 0;
    this.lastY = 0;
    this.touchMove = { x: 0, y: 0 };
    this.touchFly = false;
    this.touchDive = false;
    this.touchJump = false;
    this.stickId = null;
    this.lookTouchId = null;
    this.touchLookLast = null;

    this._bindKeyboard();
    this._bindPointer();
    this._bindTouch();
  }

  _bindKeyboard() {
    const blocked = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);
    window.addEventListener('keydown', (event) => {
      if (event.target && /INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      if (!this.enabled) return;
      if (blocked.has(event.code)) event.preventDefault();
      if (event.repeat) return;
      this.keys.add(event.code);
      this.justPressed.add(event.code);
    });
    window.addEventListener('keyup', (event) => {
      this.keys.delete(event.code);
    });
    window.addEventListener('blur', () => this.reset());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.reset();
    });
  }

  _bindPointer() {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', (event) => {
      if (!this.enabled) return;
      if (event.pointerType === 'touch') return; // touch look handled below
      if (event.button !== 0) return;
      this.dragging = true;
      this.dragId = event.pointerId;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      canvas.classList.add('grabbing');
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!this.dragging || event.pointerId !== this.dragId) return;
      const dx = event.clientX - this.lastX;
      const dy = event.clientY - this.lastY;
      this.lastX = event.clientX;
      this.lastY = event.clientY;
      if (this.lookHandler) this.lookHandler(dx, dy);
    });
    const end = (event) => {
      if (event.pointerId === this.dragId) {
        this.dragging = false;
        this.dragId = null;
        canvas.classList.remove('grabbing');
      }
      if (event.pointerId === this.lookTouchId) {
        this.lookTouchId = null;
        this.touchLookLast = null;
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('wheel', (event) => {
      if (!this.enabled) return;
      event.preventDefault();
      if (this.zoomHandler) this.zoomHandler(event.deltaY * 0.004);
    }, { passive: false });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  _bindTouch() {
    const canvas = this.canvas;
    canvas.addEventListener('pointerdown', (event) => {
      if (!this.enabled || event.pointerType !== 'touch') return;
      if (this.lookTouchId !== undefined && this.lookTouchId !== null) return;
      this.lookTouchId = event.pointerId;
      this.touchLookLast = { x: event.clientX, y: event.clientY };
      try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    });
    canvas.addEventListener('pointermove', (event) => {
      if (event.pointerType !== 'touch' || event.pointerId !== this.lookTouchId) return;
      const dx = event.clientX - this.touchLookLast.x;
      const dy = event.clientY - this.touchLookLast.y;
      this.touchLookLast = { x: event.clientX, y: event.clientY };
      if (this.lookHandler) this.lookHandler(dx * 1.25, dy * 1.25);
    });
    const endLook = (event) => {
      if (event.pointerId === this.lookTouchId) {
        this.lookTouchId = null;
        this.touchLookLast = null;
      }
    };
    canvas.addEventListener('pointerup', endLook);
    canvas.addEventListener('pointercancel', endLook);

    if (this.stick) {
      const updateStick = (event) => {
        const rect = this.stick.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const radius = rect.width * 0.42;
        let dx = (event.clientX - cx) / radius;
        let dy = (event.clientY - cy) / radius;
        const length = Math.hypot(dx, dy);
        if (length > 1) { dx /= length; dy /= length; }
        this.touchMove.x = Math.abs(dx) < 0.1 ? 0 : dx;
        this.touchMove.y = Math.abs(dy) < 0.1 ? 0 : dy;
        if (this.knob) this.knob.style.transform = `translate(${dx * radius}px, ${dy * radius}px)`;
      };
      const releaseStick = (event) => {
        if (event.pointerId !== this.stickId) return;
        this.stickId = null;
        this.touchMove.x = 0;
        this.touchMove.y = 0;
        if (this.knob) this.knob.style.transform = 'translate(0px, 0px)';
      };
      this.stick.addEventListener('pointerdown', (event) => {
        if (!this.enabled) return;
        event.preventDefault();
        this.stickId = event.pointerId;
        try { this.stick.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        updateStick(event);
      });
      this.stick.addEventListener('pointermove', (event) => {
        if (event.pointerId !== this.stickId) return;
        updateStick(event);
      });
      this.stick.addEventListener('pointerup', releaseStick);
      this.stick.addEventListener('pointercancel', releaseStick);
    }

    const bindHold = (element, onDown, onUp) => {
      if (!element) return;
      let activeId = null;
      element.addEventListener('pointerdown', (event) => {
        if (!this.enabled) return;
        event.preventDefault();
        event.stopPropagation();
        activeId = event.pointerId;
        try { element.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        onDown();
      });
      const release = (event) => {
        if (event.pointerId !== activeId) return;
        activeId = null;
        onUp();
      };
      element.addEventListener('pointerup', release);
      element.addEventListener('pointercancel', release);
      element.addEventListener('lostpointercapture', release);
    };

    bindHold(
      this.flyButton,
      () => { this.touchFly = true; this.touchJump = true; },
      () => { this.touchFly = false; this.touchJump = false; }
    );
    bindHold(
      this.diveButton,
      () => { this.touchDive = true; },
      () => { this.touchDive = false; }
    );
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (!enabled) this.reset();
  }

  reset() {
    this.keys.clear();
    this.justPressed.clear();
    this.dragging = false;
    this.dragId = null;
    this.lookTouchId = null;
    this.touchMove.x = 0;
    this.touchMove.y = 0;
    this.touchFly = false;
    this.touchDive = false;
    this.touchJump = false;
    if (this.knob) this.knob.style.transform = 'translate(0px, 0px)';
    this.canvas.classList.remove('grabbing');
  }

  /* Controls for one frame. `jump` is edge-triggered. */
  read() {
    const k = this.keys;
    const forward = clamp(((k.has('KeyW') || k.has('ArrowUp')) ? 1 : 0) - ((k.has('KeyS') || k.has('ArrowDown')) ? 1 : 0) - this.touchMove.y, -1, 1);
    const right = clamp(((k.has('KeyD') || k.has('ArrowRight')) ? 1 : 0) - ((k.has('KeyA') || k.has('ArrowLeft')) ? 1 : 0) + this.touchMove.x, -1, 1);
    const jump = this.justPressed.has('Space') || this.touchJump;
    const ascend = k.has('Space') || this.touchFly || this.touchJump;
    const descend = k.has('ShiftLeft') || k.has('ShiftRight') || k.has('ControlLeft') || this.touchDive;
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight') || Math.hypot(this.touchMove.x, this.touchMove.y) > 0.94;
    return {
      forward,
      right,
      jump,
      ascend,
      descend,
      sprint,
      sing: this.justPressed.has('KeyE') || this.justPressed.has('KeyF'),
      photo: this.justPressed.has('KeyP'),
      mute: this.justPressed.has('KeyM'),
      escape: this.justPressed.has('Escape'),
      recenter: this.justPressed.has('KeyC')
    };
  }

  endFrame() {
    this.justPressed.clear();
    this.touchJump = false;
  }
}
