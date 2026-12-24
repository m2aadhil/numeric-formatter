import { Component } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';

import { NumericFormatterDirective } from './numeric-formatter.directive';
import { NumericFormatterModule } from './numeric-formatter.module';

@Component({
  template: `<input numericformatter [(ngModel)]="value"
    [maxNumLength]="maxNumLength"
    [minDecimals]="minDecimals"
    [maxDecimals]="maxDecimals"
    [displaySeperator]="displaySeperator"
    [maxValue]="maxValue"
    [minValue]="minValue"
    [allowNegative]="allowNegative">`
})
class HostComponent {
  value: any = '';
  maxNumLength = 100;
  minDecimals = 0;
  maxDecimals = 100;
  displaySeperator = false;
  maxValue: number = null;
  minValue: number = null;
  allowNegative = false;
}

describe('NumericFormatterDirective', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let input: HTMLInputElement;
  let directive: NumericFormatterDirective;
  let emitSpy: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      declarations: [HostComponent],
      imports: [FormsModule, NumericFormatterModule]
    });
  });

  /** Creates the host with the given @Input values, then flushes NgModel's async write. */
  function render(props: any = {}): void {
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    Object.keys(props).forEach((prop: string) => {
      (host as any)[prop] = props[prop];
    });
    fixture.detectChanges();
    tick();
    fixture.detectChanges();
    const debugEl = fixture.debugElement.query(By.directive(NumericFormatterDirective));
    input = debugEl.nativeElement;
    directive = debugEl.injector.get(NumericFormatterDirective);
    emitSpy = spyOn(directive.ngModelChange, 'emit').and.callThrough();
  }

  function sync(): void {
    tick();
    fixture.detectChanges();
    tick();
  }

  function focusInput(): void {
    input.focus();
    expect(document.activeElement).toBe(input);
    fixture.detectChanges();
    tick();
  }

  function select(start: number, end: number): void {
    input.setSelectionRange(start, end);
  }

  function rawKeyDown(key: string, opts: any = {}): KeyboardEvent {
    const ev = new (window as any).KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ctrlKey: !!opts.ctrlKey,
      metaKey: !!opts.metaKey,
      shiftKey: !!opts.shiftKey
    });
    if (opts.keyCode !== undefined) {
      Object.defineProperty(ev, 'keyCode', { get: () => opts.keyCode });
    }
    input.dispatchEvent(ev);
    return ev;
  }

  /** Simulates what the browser does for an accepted key: beforeinput -> mutate -> input. */
  function simulateInsert(text: string, inputType: string = 'insertText'): void {
    const before = new (window as any).InputEvent('beforeinput', {
      inputType, data: text, bubbles: true, cancelable: true
    });
    input.dispatchEvent(before);
    if (before.defaultPrevented) {
      return;
    }
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.setRangeText(text, start, end, 'end');
    const after = new (window as any).InputEvent('input', { inputType, data: text, bubbles: true });
    input.dispatchEvent(after);
  }

  /** Presses one key. Printable keys also run the browser default action unless prevented. */
  function pressKey(k: string, opts: any = {}): KeyboardEvent {
    const ev = rawKeyDown(k, opts);
    if (!ev.defaultPrevented && opts.insert !== false) {
      simulateInsert(typeof opts.insert === 'string' ? opts.insert : k);
    }
    const up = new (window as any).KeyboardEvent('keyup', {
      key: k, bubbles: true, cancelable: true, ctrlKey: !!opts.ctrlKey, metaKey: !!opts.metaKey
    });
    input.dispatchEvent(up);
    sync();
    return ev;
  }

  function type(text: string): void {
    for (let i = 0; i < text.length; i++) {
      pressKey(text.charAt(i));
    }
  }

  function paste(text: string): Event {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    let ev: any;
    try {
      ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    } catch (e) {
      ev = new (window as any).Event('paste', { bubbles: true, cancelable: true });
    }
    if (!ev.clipboardData) {
      Object.defineProperty(ev, 'clipboardData', { value: dt });
    }
    input.dispatchEvent(ev);
    sync();
    return ev;
  }

  function drop(text: string): Event {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    let ev: any;
    try {
      ev = new (window as any).DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
    } catch (e) {
      ev = new (window as any).Event('drop', { bubbles: true, cancelable: true });
    }
    if (!ev.dataTransfer) {
      Object.defineProperty(ev, 'dataTransfer', { value: dt });
    }
    input.dispatchEvent(ev);
    sync();
    return ev;
  }

  /** Simulates an IME composition that produces finalValue. */
  function compose(finalValue: string): void {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    input.value = finalValue;
    input.dispatchEvent(new (window as any).InputEvent('input', {
      inputType: 'insertCompositionText', data: finalValue, isComposing: true, bubbles: true
    }));
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: finalValue }));
    sync();
  }

  function blur(): void {
    input.dispatchEvent(new FocusEvent('blur', { bubbles: false }));
    sync();
    input.blur();
    sync();
  }

  function lastEmitted(): any {
    if (!emitSpy.calls.count()) {
      return undefined;
    }
    return emitSpy.calls.mostRecent().args[0];
  }

  // ---------------------------------------------------------------------------
  // Regression cases — pass before and after the fix.
  // ---------------------------------------------------------------------------
  describe('existing behaviour (regression)', () => {
    it('R1: types digits through to the model', fakeAsync(() => {
      render();
      focusInput();
      type('123');
      expect(input.value).toBe('123');
      expect(host.value).toBe('123');
    }));

    it('R2: blocks digits past maxNumLength when maxDecimals is 0', fakeAsync(() => {
      render({ maxNumLength: 4, maxDecimals: 0 });
      focusInput();
      type('12345');
      expect(input.value).toBe('1234');
      expect(host.value).toBe('1234');
    }));

    it('R3: blocks digits past maxDecimals', fakeAsync(() => {
      render({ maxDecimals: 2 });
      focusInput();
      type('12.345');
      expect(input.value).toBe('12.34');
      expect(host.value).toBe('12.34');
    }));

    it('R4: blocks a decimal separator at index 0 and a second separator', fakeAsync(() => {
      render({ maxDecimals: 2 });
      focusInput();
      expect(pressKey('.').defaultPrevented).toBe(true);
      expect(input.value).toBe('');
      type('12');
      expect(pressKey('.').defaultPrevented).toBe(false);
      expect(input.value).toBe('12.');
      expect(pressKey('.').defaultPrevented).toBe(true);
      expect(input.value).toBe('12.');
    }));

    it('R5: inserts the decimal separator on keyup when minDecimals > 0', fakeAsync(() => {
      render({ maxNumLength: 10, minDecimals: 3, value: '1.000' });
      focusInput();
      select(0, 5);
      type('1234567');
      expect(input.value).toBe('123456.7');
      expect(lastEmitted()).toBe('123456.7');
      expect(host.value).toBe('123456.7');
    }));

    it('R6: masks thousands separators without changing the model', fakeAsync(() => {
      render({ displaySeperator: true, value: 1234567.5 });
      expect(input.value).toBe('1,234,567.5');
      expect(host.value).toBe(1234567.5);
      focusInput();
      expect(input.value).toBe('1234567.5');
      blur();
      expect(input.value).toBe('1,234,567.5');
      expect(host.value).toBe(1234567.5);
    }));

    it('R7: enforces maxValue while typing', fakeAsync(() => {
      render({ maxValue: 100 });
      focusInput();
      type('10');
      expect(pressKey('1').defaultPrevented).toBe(true);
      expect(input.value).toBe('10');
      expect(pressKey('0').defaultPrevented).toBe(false);
      expect(input.value).toBe('100');
      expect(host.value).toBe('100');
    }));

    it('R8: clamps to minValue on blur', fakeAsync(() => {
      render({ minValue: 10 });
      focusInput();
      type('5');
      blur();
      expect(lastEmitted()).toBe('10');
      expect(host.value).toBe('10');
    }));

    it('R9a: blocks the minus sign when allowNegative is false', fakeAsync(() => {
      render({ maxNumLength: 10, allowNegative: false });
      focusInput();
      expect(pressKey('-').defaultPrevented).toBe(true);
      expect(input.value).toBe('');
    }));

    it('R9b: allows a minus sign only at index 0 when allowNegative is true', fakeAsync(() => {
      render({ maxNumLength: 10, allowNegative: true });
      focusInput();
      expect(pressKey('-').defaultPrevented).toBe(false);
      expect(input.value).toBe('-');
      type('5');
      expect(input.value).toBe('-5');
      expect(host.value).toBe('-5');
      input.setSelectionRange(1, 1);
      expect(pressKey('-').defaultPrevented).toBe(true);
    }));

    it('R10: pads decimals on blur when minDecimals > 0', fakeAsync(() => {
      render({ minDecimals: 2, value: '5.00' });
      focusInput();
      select(0, 4);
      type('7');
      blur();
      expect(lastEmitted()).toBe('7.00');
      expect(host.value).toBe('7.00');
    }));

    it('R11: allow-lists navigation and clipboard shortcuts, blocks letters and space', fakeAsync(() => {
      render({ maxNumLength: 10 });
      focusInput();
      type('12');
      ['Backspace', 'Delete', 'Tab', 'Escape', 'Enter', 'Home', 'End', 'ArrowLeft', 'ArrowRight'].forEach((k: string) => {
        expect(rawKeyDown(k, { insert: false }).defaultPrevented).toBe(false);
      });
      expect(rawKeyDown('a', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(rawKeyDown('c', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(rawKeyDown('v', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(rawKeyDown('x', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(rawKeyDown('a', { metaKey: true }).defaultPrevented).toBe(false);
      expect(rawKeyDown('a').defaultPrevented).toBe(true);
      expect(rawKeyDown(' ').defaultPrevented).toBe(true);
    }));

    it('R12: trims whitespace and newlines around pasted text', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      paste('  42\n');
      expect(input.value).toBe('42');
      expect(lastEmitted()).toBe('42');
      expect(host.value).toBe('42');
    }));

    it('R13: replaces a full value with a new digit when everything is selected', fakeAsync(() => {
      render({ maxNumLength: 4, maxDecimals: 0 });
      focusInput();
      type('1234');
      select(0, 4);
      expect(pressKey('5').defaultPrevented).toBe(false);
      expect(input.value).toBe('5');
      expect(host.value).toBe('5');
    }));

    it('R14: accepts a valid drop', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      drop('42');
      expect(input.value).toBe('42');
      expect(lastEmitted()).toBe('42');
    }));

    it('R15: stops at maxNumLength when maxDecimals > 0 and blocks a separator after it', fakeAsync(() => {
      render({ maxNumLength: 5, maxDecimals: 2 });
      focusInput();
      type('12345');
      expect(input.value).toBe('12345');
      expect(pressKey('.').defaultPrevented).toBe(true);
      expect(pressKey('6').defaultPrevented).toBe(true);
      expect(input.value).toBe('12345');
    }));
  });

  // ---------------------------------------------------------------------------
  // HIGH-1: paste/drop validation bypass
  // ---------------------------------------------------------------------------
  describe('HIGH-1: paste and drop validation', () => {
    const rejects = ['0x10', '.5', '5.', '+5', '.123456789', '12,34'];
    rejects.forEach((text: string) => {
      it(`rejects pasting ${JSON.stringify(text)}`, fakeAsync(() => {
        render({ maxNumLength: 10, maxDecimals: 2 });
        focusInput();
        const ev: any = paste(text);
        expect(ev.defaultPrevented).toBe(true);
        expect(emitSpy).not.toHaveBeenCalled();
        expect(input.value).toBe('');
        expect(host.value).toBe('');
      }));
    });

    it('P5: rejects dropping scientific notation', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      drop('1e4');
      expect(emitSpy).not.toHaveBeenCalled();
      expect(input.value).toBe('');
      expect(host.value).toBe('');
    }));

    it('P8: strips valid thousands separators in one go', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      paste('1,234,567');
      expect(input.value).toBe('1234567');
      expect(input.selectionStart).toBe(7);
      expect(lastEmitted()).toBe('1234567');
      expect(host.value).toBe('1234567');
    }));

    it('P9: pastes at the caret and places the caret after the pasted text', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, value: '12' });
      focusInput();
      select(1, 1);
      paste('34');
      expect(input.value).toBe('1342');
      expect(input.selectionStart).toBe(3);
      expect(lastEmitted()).toBe('1342');
    }));

    it('P10: pastes over a selection', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, value: '1234' });
      focusInput();
      select(1, 3);
      paste('9');
      expect(input.value).toBe('194');
      expect(input.selectionStart).toBe(2);
      expect(lastEmitted()).toBe('194');
    }));

    it('P11: rejects a paste whose combined length exceeds maxNumLength', fakeAsync(() => {
      render({ maxNumLength: 5, maxDecimals: 100 });
      focusInput();
      paste('1234.56');
      expect(emitSpy).not.toHaveBeenCalled();
      expect(input.value).toBe('');
    }));

    it('P12a: rejects a negative paste when allowNegative is false', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, allowNegative: false });
      focusInput();
      paste('-5');
      expect(emitSpy).not.toHaveBeenCalled();
      expect(input.value).toBe('');
    }));

    it('P12b: accepts a negative paste when allowNegative is true', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, allowNegative: true });
      focusInput();
      paste('-5');
      expect(input.value).toBe('-5');
      expect(lastEmitted()).toBe('-5');
    }));

    it('P13: normalises full-width digits', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      paste('\uff11\uff12');
      expect(input.value).toBe('12');
      expect(lastEmitted()).toBe('12');
    }));

    it('P14: rejects a paste above maxValue', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, maxValue: 100 });
      focusInput();
      paste('101');
      expect(emitSpy).not.toHaveBeenCalled();
      expect(input.value).toBe('');
    }));
  });

  // ---------------------------------------------------------------------------
  // HIGH-2: IME / soft keyboard input
  // ---------------------------------------------------------------------------
  describe('HIGH-2: IME keys and non-keyboard input', () => {
    it('I1: does not prevent or mutate on Process, Unidentified, Dead, empty key or keyCode 229', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, value: '1234' });
      focusInput();
      select(1, 3);
      ['Process', 'Unidentified', 'Dead', ''].forEach((k: string) => {
        const ev = rawKeyDown(k);
        expect(ev.defaultPrevented).toBe(false);
        expect(input.value).toBe('1234');
      });
      const ev229 = rawKeyDown('a', { keyCode: 229 });
      expect(ev229.defaultPrevented).toBe(false);
      expect(input.value).toBe('1234');
    }));

    it('I2: accepts a valid composition', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      compose('12');
      expect(input.value).toBe('12');
      expect(host.value).toBe('12');
    }));

    it('I3: reverts a composition that produces a non-numeric value', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      compose('1a');
      expect(input.value).toBe('');
      expect(host.value).toBe('');
    }));

    it('I4: reverts an invalid soft-keyboard insertion arriving through beforeinput/input', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2 });
      focusInput();
      expect(rawKeyDown('Unidentified').defaultPrevented).toBe(false);
      simulateInsert('a');
      sync();
      expect(input.value).toBe('');
      expect(host.value).toBe('');
    }));

    it('I5: reverts an autofill-style value that bypasses keydown', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, maxValue: 100, value: '5' });
      focusInput();
      input.value = '99999';
      input.dispatchEvent(new (window as any).InputEvent('input', {
        inputType: 'insertText', data: '99999', bubbles: true
      }));
      sync();
      expect(input.value).toBe('5');
      expect(host.value).toBe('5');
    }));

    it('I6: skips the keyup auto-decimal while composing', fakeAsync(() => {
      render({ maxNumLength: 10, minDecimals: 3, value: '1.000' });
      focusInput();
      input.value = '1234567';
      input.dispatchEvent(new (window as any).KeyboardEvent('keyup', {
        key: '7', bubbles: true, isComposing: true
      }));
      sync();
      expect(input.value).toBe('1234567');
    }));

    it('I7: keeps deletion unrestricted (pins current behaviour)', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, maxValue: 100, value: '99.5' });
      focusInput();
      select(3, 3);
      expect(rawKeyDown('Backspace').defaultPrevented).toBe(false);
      input.dispatchEvent(new (window as any).InputEvent('beforeinput', {
        inputType: 'deleteContentBackward', bubbles: true, cancelable: true
      }));
      input.setRangeText('', 2, 3, 'start');
      input.dispatchEvent(new (window as any).InputEvent('input', {
        inputType: 'deleteContentBackward', bubbles: true
      }));
      sync();
      expect(input.value).toBe('995');
      expect(host.value).toBe('995');
    }));

    it('I8: strips grouping commas that reach the input handler and keeps the caret aligned', fakeAsync(() => {
      render({ displaySeperator: true, maxNumLength: 10, maxDecimals: 2, value: 1234567 });
      expect(input.value).toBe('1,234,567');
      focusInput();
      expect(input.value).toBe('1234567');
      input.value = '1,234,500';
      input.setSelectionRange(4, 4);
      input.dispatchEvent(new (window as any).InputEvent('input', {
        inputType: 'insertText', data: '1,234,500', bubbles: true
      }));
      sync();
      expect(input.value).toBe('1234500');
      expect(input.selectionStart).toBe(3);
      expect(host.value).toBe('1234500');
    }));
  });

  // ---------------------------------------------------------------------------
  // HIGH-3: editing with a selection
  // ---------------------------------------------------------------------------
  describe('HIGH-3: mid-string edits with a selection', () => {
    it('S1: replaces the selected characters in place', fakeAsync(() => {
      render({ maxNumLength: 100, maxDecimals: 100 });
      focusInput();
      type('1234');
      select(1, 3);
      expect(pressKey('9').defaultPrevented).toBe(false);
      expect(input.value).toBe('194');
      expect(input.selectionStart).toBe(2);
      expect(host.value).toBe('194');
    }));

    it('S2: same edit with maxNumLength 4 and maxDecimals 0', fakeAsync(() => {
      render({ maxNumLength: 4, maxDecimals: 0 });
      focusInput();
      type('1234');
      select(1, 3);
      expect(pressKey('9').defaultPrevented).toBe(false);
      expect(input.value).toBe('194');
      expect(input.selectionStart).toBe(2);
    }));

    it('S3: validates maxValue against the value the edit would produce', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, maxValue: 500, value: '100' });
      focusInput();
      select(0, 1);
      expect(pressKey('9').defaultPrevented).toBe(true);
      expect(input.value).toBe('100');
      expect(pressKey('4').defaultPrevented).toBe(false);
      expect(input.value).toBe('400');
      expect(host.value).toBe('400');
    }));

    it('S4: inserts a digit mid-string when minDecimals > 0 and keeps the caret', fakeAsync(() => {
      render({ maxNumLength: 10, minDecimals: 3, value: '1.000' });
      focusInput();
      select(0, 5);
      type('123456');
      expect(input.value).toBe('123456');
      select(2, 2);
      expect(pressKey('9').defaultPrevented).toBe(false);
      expect(input.value).toBe('129345.6');
      expect(input.selectionStart).toBe(3);
      expect(lastEmitted()).toBe('129345.6');
    }));

    it('S5: replaces a selection with the decimal separator', fakeAsync(() => {
      render({ maxNumLength: 10, maxDecimals: 2, value: '1234' });
      focusInput();
      select(2, 4);
      expect(pressKey('.').defaultPrevented).toBe(false);
      expect(input.value).toBe('12.');
      expect(input.selectionStart).toBe(3);
    }));
  });
});
