import { Directive, OnInit, Input, Output, EventEmitter, ElementRef, HostListener, AfterViewChecked } from '@angular/core';
import { DecimalPipe } from '@angular/common';

interface InputSnapshot {
  value: string;
  start: number;
  end: number;
}

@Directive({
  providers: [DecimalPipe],
  selector: '[numericformatter]'
})
export class NumericFormatterDirective implements OnInit, AfterViewChecked {

  @Input() maxValue: number = null;
  @Input() minValue: number = null;
  @Input() maxNumLength: number = 100;
  @Input() maxDecimals: number = 100;
  @Input() minDecimals: number = 0;
  @Input() displaySeperator: boolean = false;
  @Input() allowNegative: boolean = false;
  @Input() ngModel: any;
  @Output() ngModelChange = new EventEmitter();
  private decimalPointer: string = '.';
  private integerCount: number;
  private el: any;
  private onType: boolean = false;
  private composing = false;
  private snapshot: InputSnapshot | null = null;
  private snapshotFresh = false;
  private pendingKeyInsert: string | null = null;
  private imeKeys = ['Process', 'Unidentified', 'Dead'];
  private fragmentPattern = /^-?\d*\.?\d*$/;
  private strictPattern = /^-?\d+(\.\d+)?$/;
  private groupingPattern = /^-?\d{1,3}(,\d{3})+(\.\d*)?$/;

  private navigationKeys = [
    'Backspace',
    'Delete',
    'Tab',
    'Escape',
    'Enter',
    'Home',
    'End',
    'ArrowLeft',
    'ArrowRight',
    'Clear',
    'Copy',
    'Paste'
  ];

  constructor(private elementRef: ElementRef, private decimalPipe: DecimalPipe) {
    this.el = this.elementRef.nativeElement;
  }

  ngOnInit(): void {
    this.init();
  }

  private init(): void {
    if (this.minDecimals > this.maxDecimals) {
      this.minDecimals = this.maxDecimals;
    }
    if (this.minDecimals > 0) {
      if (this.maxDecimals == 0) {
        this.maxDecimals = this.minDecimals;
      }
      this.integerCount = this.maxNumLength - this.minDecimals - 1;
    } else {
      this.integerCount = this.maxNumLength;
    }
  }

  ngAfterViewChecked(): void {
    if (!this.onType && this.ngModel != undefined && this.ngModel != null) {
      if (this.displaySeperator) {
        let pipe: string = '1.' + this.minDecimals + '-' + this.maxDecimals;
        this.el.value = this.decimalPipe.transform(this.ngModel, pipe);
      } else {
        if (this.minDecimals > 0) {
          let index = this.getPointerIndex(this.ngModel, this.decimalPointer);
          if (index >= this.el.value.length - this.minDecimals) {
            this.ngModelChange.emit(Number(this.ngModel).toFixed(this.minDecimals));
          } else if (index < 0) {
            this.ngModelChange.emit(Number(this.ngModel).toFixed(this.minDecimals));
          }
        }
      }
    }
  }

  @HostListener('blur')
  onBlur() {
    if (this.displaySeperator) {
      let pipe: string = '1.' + this.minDecimals + '-' + this.maxDecimals;
      this.el.value = this.decimalPipe.transform(this.ngModel, pipe);
    } else {
      if (this.minDecimals > 0) {
        let index = this.getPointerIndex(this.ngModel, this.decimalPointer);
        if (index >= this.el.value.length - this.minDecimals) {
          this.ngModelChange.emit(Number(this.ngModel).toFixed(this.minDecimals));
        } else if (index < 0) {
          this.ngModelChange.emit(Number(this.ngModel).toFixed(this.minDecimals));
        }
      }
    }
    if (this.minValue && this.ngModel) {
      if (this.ngModel < this.minValue) {
        this.ngModelChange.emit(Number(this.minValue).toFixed(this.minDecimals));
      }
    }
    this.onType = false;
  }

  @HostListener('focus')
  onFocus() {
    let selectionStart = this.el.selectionStart;
    let selectionEnd = this.el.selectionEnd;
    this.onType = true;
    this.el.value = this.el.value.replace(new RegExp(',', 'g'), '');
    this.el.selectionStart = selectionStart;
    this.el.selectionEnd = selectionEnd;
  }

  private getSelectionRange(): { start: number, end: number } {
    if (typeof this.el.selectionStart !== 'number' || typeof this.el.selectionEnd !== 'number') {
      return { start: this.el.value.length, end: this.el.value.length };
    }
    return {
      start: Math.min(this.el.selectionStart, this.el.selectionEnd),
      end: Math.max(this.el.selectionStart, this.el.selectionEnd)
    };
  }

  private removeSelection(value: string, start: number, end: number): string {
    return value.slice(0, start) + value.slice(end);
  }

  private canSetSelection(): boolean {
    return typeof this.el.selectionStart === 'number' && document.activeElement === this.el;
  }

  private writeElementValue(value: string, start: number, end?: number): void {
    if (this.el.value !== value) {
      this.el.value = value;
    }
    if (this.canSetSelection()) {
      this.el.setSelectionRange(start, end === undefined ? start : end);
    }
  }

  private captureSnapshot(): void {
    const range = this.getSelectionRange();
    this.snapshot = { value: this.el.value, start: range.start, end: range.end };
    this.snapshotFresh = true;
  }

  private normalizeDigits(text: string): string {
    let out = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      const code = text.charCodeAt(i);
      if (code >= 0xff10 && code <= 0xff19) {
        out += String.fromCharCode(code - 0xff10 + 48);
      } else if (ch === '\uff0e') {
        out += '.';
      } else if (ch === '\uff0c') {
        out += ',';
      } else if (ch === '\uff0d' || ch === '\u2212') {
        out += '-';
      } else {
        out += ch;
      }
    }
    return out;
  }

  private stripGroupingCommas(text: string): string | null {
    if (text.indexOf(',') < 0) {
      return text;
    }
    if (this.groupingPattern.test(text)) {
      return text.replace(/,/g, '');
    }
    return null;
  }

  private parseExternalText(raw: string): string | null {
    if (raw === undefined || raw === null) {
      return null;
    }
    const text = this.normalizeDigits(String(raw).trim());
    const stripped = this.stripGroupingCommas(text);
    if (stripped === null || stripped.length === 0) {
      return null;
    }
    if (!this.fragmentPattern.test(stripped)) {
      return null;
    }
    return stripped;
  }

  private currentRawValue(): InputSnapshot {
    const range = this.getSelectionRange();
    const raw: string = this.el.value;
    if (raw.indexOf(',') < 0) {
      return { value: raw, start: range.start, end: range.end };
    }
    const removedBefore = (index: number) => this.shiftIndexAfterCommaRemoval(raw, index);
    return { value: raw.replace(/,/g, ''), start: removedBefore(range.start), end: removedBefore(range.end) };
  }

  private shiftIndexAfterCommaRemoval(raw: string, index: number): number {
    let removed = 0;
    const limit = Math.min(index, raw.length);
    for (let i = 0; i < limit; i++) {
      if (raw.charAt(i) === ',') {
        removed++;
      }
    }
    return index - removed;
  }

  private insertString(index: number, value: string, char: string): string {
    return value.slice(0, index) + char + value.slice(index, value.length);
  }

  private getPointerIndex(value: string, pointer: string): number {
    return value.indexOf(pointer);
  }

  private isImeOrEmptyKey(e: KeyboardEvent): boolean {
    if (!e.key) {
      return true;
    }
    if ((e as any).isComposing === true || e.keyCode === 229) {
      return true;
    }
    return this.imeKeys.indexOf(e.key) > -1;
  }

  @HostListener('keydown', ['$event'])
  onKeyDown(e: KeyboardEvent) {
    if (this.isImeOrEmptyKey(e)) {
      return;
    }
    this.captureSnapshot();
    const range = this.getSelectionRange();
    const raw: string = this.el.value;
    const virtualValue = this.removeSelection(raw, range.start, range.end);
    const proposed = this.spliceSlice(raw, range.start, range.end - range.start, e.key);

    if (/^[0-9]$/.test(e.key)) {
      let blocked: boolean;
      if (this.maxDecimals > 0) {
        blocked = virtualValue.length > this.maxNumLength || this.preventType(virtualValue, range.start);
      } else {
        blocked = virtualValue.length >= this.maxNumLength;
      }
      if (!blocked && this.maxValue != null && this.exceedsMaxValue(proposed)) {
        blocked = true;
      }
      if (blocked) {
        e.preventDefault();
      } else {
        this.pendingKeyInsert = proposed;
      }
      return;
    }

    if (this.navigationKeys.indexOf(e.key) > -1 || // Allow: navigation keys: backspace, delete, arrows etc.
      (e.key === 'a' && e.ctrlKey === true) || // Allow: Ctrl+A
      (e.key === 'c' && e.ctrlKey === true) || // Allow: Ctrl+C
      (e.key === 'v' && e.ctrlKey === true) || // Allow: Ctrl+V
      (e.key === 'x' && e.ctrlKey === true) || // Allow: Ctrl+X
      (e.key === 'a' && e.metaKey === true) || // Allow: Cmd+A (Mac)
      (e.key === 'c' && e.metaKey === true) || // Allow: Cmd+C (Mac)
      (e.key === 'v' && e.metaKey === true) || // Allow: Cmd+V (Mac)
      (e.key === 'x' && e.metaKey === true) // Allow: Cmd+X (Mac)
    ) {
      return;
    }

    if (this.validNegative(e.key, virtualValue, range.start)) {
      this.pendingKeyInsert = proposed;
      return;
    }

    if (e.key === this.decimalPointer && this.maxDecimals > 0) {
      const pIndex: number = this.getPointerIndex(virtualValue, this.decimalPointer);
      const invalid = pIndex > 0 ||
        virtualValue.length >= this.maxNumLength ||
        range.start === 0 ||
        range.start >= this.maxNumLength - 1 ||
        range.start < virtualValue.length - this.maxDecimals;
      if (invalid) {
        e.preventDefault();
      } else {
        this.pendingKeyInsert = proposed;
      }
      return;
    }

    e.preventDefault();
  }

  private validNegative(key: string, value: string, caret: number): boolean {
    if (this.allowNegative && key === '-') {
      if (this.getPointerIndex(value, '-') >= 0) {
        return false;
      } else if (caret > 0) {
        return false;
      } else {
        return true;
      }
    }
    return false;
  }

  private preventType(value: string, caret: number): boolean {
    const pIndex: number = this.getPointerIndex(value, this.decimalPointer);
    if (pIndex > 0) {
      if (caret <= pIndex) {
        if (value.split(this.decimalPointer)[0].length >= this.integerCount || value.length >= this.maxNumLength) {
          return true;
        }
      } else {
        if (value.split(this.decimalPointer)[1].length >= this.maxDecimals || value.length >= this.maxNumLength) {
          return true;
        }
      }
    } else {
      if (value.split(this.decimalPointer)[0].length >= this.integerCount) {
        if (this.minDecimals < 1 || value.length >= this.maxNumLength) {
          return true;
        } else if (value.length >= this.maxNumLength - 1) {
          return true;
        }
      }
    }
    return false;
  }

  private exceedsMaxValue(proposed: string): boolean {
    return Number(proposed) > this.maxValue;
  }

  @HostListener('beforeinput', ['$event'])
  onBeforeInput(e: any) {
    if (this.composing || e.isComposing) {
      return;
    }
    this.captureSnapshot();
  }

  @HostListener('input', ['$event'])
  onInput(e: any) {
    if (this.composing || e.isComposing) {
      return;
    }
    this.reconcileInput(e.inputType);
  }

  @HostListener('compositionstart')
  onCompositionStart() {
    this.composing = true;
    this.captureSnapshot();
  }

  @HostListener('compositionend')
  onCompositionEnd() {
    this.composing = false;
    this.reconcileInput('insertCompositionText');
  }

  @HostListener('keyup', ['$event'])
  onKeyUp(e: KeyboardEvent) {
    if (this.composing || (e as any).isComposing) {
      return;
    }
    this.pendingKeyInsert = null;
    this.snapshotFresh = false;
    if (this.el.value.length > this.integerCount && this.minDecimals > 0 &&
      this.getPointerIndex(this.el.value, this.decimalPointer) < 0) {
      const range = this.getSelectionRange();
      const newValue = this.insertString(this.integerCount, this.el.value, this.decimalPointer);
      const caret = range.start >= this.integerCount ? range.start + 1 : range.start;
      this.writeElementValue(newValue, caret);
      this.ngModelChange.emit(newValue);
    }
  }

  @HostListener('paste', ['$event'])
  onPaste(event: ClipboardEvent) {
    event.preventDefault();
    const text: string = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
    this.insertExternalText(text);
  }

  @HostListener('drop', ['$event'])
  onDrop(event: DragEvent) {
    event.preventDefault();
    const text: string = event.dataTransfer ? event.dataTransfer.getData('text') : '';
    this.el.focus();
    this.insertExternalText(text);
  }

  private insertExternalText(raw: string): boolean {
    const clip: string | null = this.parseExternalText(raw);
    if (clip === null) {
      return false;
    }
    const current = this.currentRawValue();
    const combined = this.spliceSlice(current.value, current.start, current.end - current.start, clip);
    if (!this.checkValidNumber(combined)) {
      return false;
    }
    this.writeElementValue(combined, current.start + clip.length);
    this.ngModelChange.emit(combined);
    return true;
  }

  private reconcileInput(inputType?: string): void {
    const snapshot = this.snapshotFresh ? this.snapshot : null;
    const approvedInsert = this.pendingKeyInsert;
    this.snapshotFresh = false;
    this.pendingKeyInsert = null;
    if (this.composing) {
      return;
    }
    if (inputType && inputType.indexOf('delete') === 0) {
      return;
    }
    const rawValue: string = this.el.value;
    if (approvedInsert !== null && rawValue === approvedInsert) {
      return;
    }
    const candidate: string | null = this.stripGroupingCommas(this.normalizeDigits(rawValue));
    if (candidate !== null && this.isAcceptableWhileTyping(candidate)) {
      if (candidate !== rawValue) {
        const range = this.getSelectionRange();
        this.writeElementValue(candidate,
          this.shiftIndexAfterCommaRemoval(rawValue, range.start),
          this.shiftIndexAfterCommaRemoval(rawValue, range.end));
        this.ngModelChange.emit(candidate);
      }
      return;
    }
    let revertValue: string;
    let revertStart: number;
    let revertEnd: number;
    if (snapshot !== null) {
      revertValue = snapshot.value;
      revertStart = snapshot.start;
      revertEnd = snapshot.end;
    } else {
      revertValue = this.ngModel === undefined || this.ngModel === null ? '' : String(this.ngModel);
      revertStart = revertValue.length;
      revertEnd = revertValue.length;
    }
    revertValue = revertValue.replace(/,/g, '');
    revertStart = Math.min(revertStart, revertValue.length);
    revertEnd = Math.min(revertEnd, revertValue.length);
    this.writeElementValue(revertValue, revertStart, revertEnd);
    this.ngModelChange.emit(revertValue);
  }

  private isAcceptableWhileTyping(value: string): boolean {
    if (typeof value !== 'string') {
      return false;
    }
    if (value.length === 0) {
      return true;
    }
    if (value.charAt(0) === '-' && !this.allowNegative) {
      return false;
    }
    if (!this.fragmentPattern.test(value)) {
      return false;
    }
    if (value.length > this.maxNumLength) {
      return false;
    }
    const pIndex = this.getPointerIndex(value, this.decimalPointer);
    if (pIndex >= 0) {
      const parts = value.split(this.decimalPointer);
      if (parts[0].length > this.integerCount || parts[1].length > this.maxDecimals) {
        return false;
      }
    } else {
      const limit = this.minDecimals > 0 ? this.maxNumLength - 1 : this.integerCount;
      if (value.length > limit) {
        return false;
      }
    }
    if (this.maxValue != null && /\d/.test(value) && Number(value) > this.maxValue) {
      return false;
    }
    return true;
  }

  private checkValidNumber(value: string): boolean {
    if (typeof value !== 'string' || value.length === 0) {
      return false;
    }
    if (value.charAt(0) === '-' && !this.allowNegative) {
      return false;
    }
    if (!this.strictPattern.test(value)) {
      return false;
    }
    if (value.length > this.maxNumLength) {
      return false;
    }
    const parts = value.split(this.decimalPointer);
    if (parts[0].length > this.integerCount) {
      return false;
    }
    if (parts.length > 1 && parts[1].length > this.maxDecimals) {
      return false;
    }
    if (this.maxValue != null && Number(value) > this.maxValue) {
      return false;
    }
    if (this.minValue != null && Number(value) < this.minValue) {
      return false;
    }
    return true;
  }

  private spliceSlice(str: string, index: number, count: number, add: string): string {
    if (index < 0) {
      index = str.length + index;
      if (index < 0) {
        index = 0;
      }
    }
    return str.slice(0, index) + (add || '') + str.slice(index + count);
  }
}
