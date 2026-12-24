I've finished reading the code and checking the toolchain. The plan is below.

**What I checked in the container** (no repo files changed):
- `ng test` does not run as configured. Webpack 4 on Node v26 fails with `ERR_OSSL_EVP_UNSUPPORTED`, so it needs `NODE_OPTIONS=--openssl-legacy-provider`.
- After that, Chromium crashes with "No usable sandbox" (uid 10000, no user namespaces). A no-sandbox headless launcher fixes it: with that I got `TOTAL: 1 SUCCESS` (the service spec).
- `npm run build` succeeded with the OpenSSL flag. I didn't try it without the flag.
- `ng lint` already reports **77 errors** before any change (double quotes, `let` → `const`, the `numericformatter` selector prefix, a missing final newline).
- The service file is not empty: it has an `@Injectable` class, so its spec compiles.
- TS 3.5's `lib.dom.d.ts` has **no `InputEvent` interface** and **no `KeyboardEvent.isComposing`**. New handlers have to use `any` casts for those.
- The Chromium crashes left `core.*` files in the repo root. I deleted them, and the working tree is clean again.

---

## 1. Root causes

**HIGH-1: paste/drop bypass**
- `onPaste` L234–237 and `onDrop` L248–252: `value.replace(",", "")` with a string pattern removes only the first comma. So `"12,34"` becomes `"1234"` and is accepted, while `"1,234,567"` becomes `"1234,567"`, which is NaN and rejected.
- `checkValidNumber` L256–272 treats `isNaN(Number(value))` as the grammar. `Number()` accepts hex (`0x10`), exponents (`1e4`), a leading `+`, and leading or trailing `.`.
- The length checks are guarded by `pIndex > 0`. When `pIndex === 0` (a leading `.`), both the integer and decimal checks are skipped, and the `pIndex < 0` branch doesn't apply either. So `.123456789` passes.
- There is no total-length (`maxNumLength`) check on paste.
- L237/L252 emit the raw string and never write `el.value` or the caret. The DOM is only updated later by NgModel's async `writeValue`, which puts the caret at the end.

**HIGH-2: IME / soft keyboard**
- L131 decides "digit" with `!isNaN(Number(e.key))`. `Process`, `Unidentified` and `Dead` are NaN, they match no allow-list entry, and they hit `else { e.preventDefault(); }` at L170–171.
- `e.key === ""` gives `Number("") === 0`, so it takes the digit path and runs `selectionUpdate()` (L132), which mutates `el.value`.
- No `input`, `beforeinput` or `composition*` listener exists, so anything that doesn't go through `keydown` is never validated.
- `onKeyUp` (L220–226) writes `el.value` unconditionally, which would also break an in-progress composition once IME keys are allowed through.

**HIGH-3: selection corruption**
- `selectionUpdate()` L120–127 removes the selection by assigning `el.value`. That collapses the caret to the end (and `.replace(slice, '')` removes the first occurrence of the selected text, not necessarily the selected position).
- The browser then performs its default insertion at the collapsed caret: selecting `23` in `1234` and typing `9` gives `149`.
- `preventType` and `maxValueValidation` (L188–217) then read the already-mutated `el.value` and stale selection indices, so the limit checks run on the wrong string.
- `onKeyUp` L223 also writes `el.value` without restoring the caret.

## 2. Design

**Principle:** never change the DOM in `keydown`. Run every check on a computed "proposed" string, and let the browser do the native insertion when it's valid. Add an `input`/composition safety net for everything `keydown` can't see.

**A. Keydown (HIGH-2, HIGH-3)**
- Compute the selection `{start, end}` (normalised min/max), `virtual = value with the selection removed`, `caret = start`, and `proposed = splice(value, start, end, key)`.
- Run the **existing rules unchanged in meaning** (same `<=`/`>=` comparisons as today, including the `minDecimals` auto-decimal allowance), but feed them `virtual`/`caret`/`proposed` instead of reading `el.value`.
- If a key is allowed, don't call `preventDefault`. The browser replaces the selection natively, so the caret is correct and the native undo stack is kept.
- Classify digits with `/^[0-9]$/.test(e.key)`.
- Before any other check, return immediately (no `preventDefault`, no mutation) when any of these is true: `this.composing`, `(e as any).isComposing`, `e.keyCode === 229`, `!e.key`, or `e.key` is in `['Process', 'Unidentified', 'Dead']`. The `input` net then validates the result.
- *Rejected:* `preventDefault` on every key, then writing `el.value` and calling `setSelectionRange` ourselves. It needs more caret maths, destroys native undo, and fights IMEs. `document.execCommand('insertText')` is deprecated and inconsistent.

**B. Strict grammar for paste/drop (HIGH-1)**
- Use regex-based grammars, never `Number()`/`parseFloat` for validation:
  - Strict final value: `^-?\d+(\.\d+)?$`, with `-` only if `allowNegative`.
  - Clipboard fragment: `^-?\d*\.?\d*$`, non-empty.
  - Commas are accepted in the clipboard text only when the grouping is valid: `^-?\d{1,3}(,\d{3})+(\.\d*)?$`. In that case all commas are stripped. Any other comma rejects the paste, so `"12,34"` is rejected and `"1,234,567"` becomes `1234567`.
- Validate the **combined** string (field value with the clipboard text spliced in at the selection), not the clipboard text alone. That way `.5` pasted after `1` gives `1.5` and is accepted, while `.5` into an empty field is rejected.
- Leading/trailing-dot fragments are rejected when the combined value isn't a strict number. I'm not normalising `.5` to `0.5` (that would silently change data, and typing already forbids a leading dot).
- Limits on the combined string, matching the current semantics, where the integer segment counts a `-` sign the same way `split('.')[0]` does today:
  - integer segment length ≤ `integerCount`
  - decimals ≤ `maxDecimals`
  - **total length ≤ `maxNumLength`** (new: closes the bypass)
  - `maxValue` / `minValue` as today
- On success: write `el.value` (the plain, comma-free combined string), put the caret at `start + clip.length`, then `emit(combined)` (still a string, as today).
  - NgModel's later async `writeValue` writes the same string. Per the HTML spec, setting an identical value doesn't move the caret.
- *Rejected:* dispatching a synthetic `input` event instead of emitting. It changes the output contract, re-enters our own handler, and causes a double emission.

**C. IME / input safety net (HIGH-2)**
- **Snapshot** `{value, start, end}` in `beforeinput` (when not composing), in `keydown` (fallback for IE11 and older Firefox), and in `compositionstart`.
- **`compositionstart`:** set `composing = true` and take the snapshot.
- **`compositionend`:** set `composing = false` and call `reconcileInput('insertCompositionText')`.
- **`input`:** if `composing` or `e.isComposing` is set, return. Otherwise call `reconcileInput(e.inputType)`.
  - This covers both Chrome's order (input, then compositionend) and Firefox's (compositionend, then input). `reconcileInput` is idempotent.
- **Leave deletion alone:** if `inputType` starts with `delete`, accept it. Backspace/Delete are unrestricted today. Reverting them could block states like `99.5` → `995` (with `maxValue` 100), which is a behaviour change and out of scope.
- **Fast path:** if `el.value === pendingKeyInsert` (the exact string `keydown` already approved), accept it without re-checking. That way the lenient check can never reject normal hardware typing.
- **Otherwise:**
  1. Map full-width characters 1:1 to ASCII: `０-９`→`0-9`, `．`→`.`, `，`→`,`, `－`/`−`→`-`. Because the mapping is 1:1, caret indices are unchanged.
  2. Strip valid-grouping commas.
  3. If `isAcceptableWhileTyping(candidate)` passes, write the candidate only if it differs from the current value, and emit only if it was written.
  4. If it fails, revert to the snapshot (value and selection). If no fresh snapshot exists (e.g. Chrome autofill fires no `beforeinput`), revert to `String(this.ngModel)`, which still holds the pre-edit model because `@Input` hasn't updated yet. Then `emit(revertValue without commas)`.
- **Why emit on revert:** the order between our `input` listener and `DefaultValueAccessor`'s isn't guaranteed. Emitting the reverted value keeps the model correct in both orders. This also covers Angular's composition buffering, which reads the value on `compositionend`.
- *Rejected:* validating only in `beforeinput`. Chrome's `insertCompositionText` isn't cancelable, Firefox < 87 and IE11 (still an Angular 8 target) lack `beforeinput`, and an `input` fallback would be needed anyway.
- *Rejected:* overriding the `value` property setter to catch programmatic writes. It's hacky and breaks the renderer.
- **Residual gap (say this explicitly in the PR):** a programmatic `el.value =` without an event, and app-side model writes, still bypass the limits. That belongs to the ControlValueAccessor phase. Writes that dispatch `input` (testing libraries, many frameworks) are covered.

## 3. File-by-file changes

**`projects/numeric-formatter/src/lib/numeric-formatter.directive.ts`**

New non-exported interface: `interface InputSnapshot { value: string; start: number; end: number; }`. Private members are omitted from the `.d.ts`, so there's no API impact.

New fields:
- `private composing = false;`
- `private snapshot: InputSnapshot = null;`
- `private snapshotFresh = false;`
- `private pendingKeyInsert: string = null;`
- `private imeKeys = ['Process', 'Unidentified', 'Dead'];`

New helpers, in file order:

| Helper | Contract |
|---|---|
| `getSelectionRange(): {start: number; end: number}` | Normalised min/max. Falls back to `{len, len}` if `selectionStart` isn't a number (e.g. `type=number`). |
| `removeSelection(value, start, end): string` | Pure. |
| `canSetSelection(): boolean` | `typeof el.selectionStart === 'number' && document.activeElement === el`. Avoids `InvalidStateError` and Safari stealing focus. |
| `writeElementValue(value: string, start: number, end?: number): void` | Sets `el.value` only if it differs, then calls `setSelectionRange(start, end ?? start)` if `canSetSelection()`. TS 3.5: write `end === undefined ? start : end` instead of `??`. **All** programmatic DOM writes in the touched methods go through this. |
| `captureSnapshot(): void` | Stores `el.value` and the selection, sets `snapshotFresh = true`. |
| `normalizeDigits(text): string` | 1:1 full-width → ASCII mapping. |
| `stripGroupingCommas(text): string \| null` | Returns the text unchanged if it has no comma. Returns the comma-free text if the grouping regex matches. Otherwise returns `null`. |
| `parseExternalText(raw): string \| null` | `trim()` (keeps the 1.2.1 trailing-newline fix) → `normalizeDigits` → `stripGroupingCommas` → must match the fragment grammar `^-?\d*\.?\d*$` and be non-empty, else `null`. |
| `currentRawValue(): InputSnapshot` | `el.value` and selection with commas removed, indices shifted down by the number of commas before each index. Defensive only, since focus already strips commas. |
| `checkValidNumber(value): boolean` | **Body rewritten, same signature.** Strict grammar plus the limits from §2B. |
| `isAcceptableWhileTyping(value): boolean` | Lenient check (a superset of every state `keydown` can produce). Shape `^-?\d*\.?\d*$` with `-` only if `allowNegative`; `length ≤ maxNumLength`. With a `.`: integer segment ≤ `integerCount` and decimals ≤ `maxDecimals`. Without a `.`: `length ≤ (minDecimals > 0 ? maxNumLength - 1 : integerCount)`. `maxValue` is checked only when `/\d/` matches. **No `minValue`** here (it's enforced on blur, as today). |
| `insertExternalText(raw): boolean` | Shared by paste and drop. Runs `parseExternalText` → `currentRawValue` → `spliceSlice` → `checkValidNumber`; on success, `writeElementValue(combined, start + clip.length)` and `emit(combined)`. |
| `reconcileInput(inputType?: string): void` | As in §2C. Always ends with `snapshotFresh = false; pendingKeyInsert = null`. |

Changed methods:
- **`selectionUpdate()`:** delete it. It's the cause of HIGH-3.
- **`preventType(e)` → `preventType(value: string, caret: number): boolean`:** same logic, reads its parameters instead of `this.el`, returns "block".
- **`maxValueValidation(e)` → `exceedsMaxValue(proposed: string): boolean`.**
- **`validNegative(key)` → `validNegative(key: string, value: string, caret: number): boolean`.** Uses `virtual`, so select-all followed by `-` is now allowed. That's a minor side effect; note it.
- **`onKeyDown`:** rewritten flow:
  1. IME/empty-key early return.
  2. `captureSnapshot()`.
  3. Compute selection, `virtual`, `proposed`.
  4. Digit: block if `maxDecimals > 0 ? (virtual.length > maxNumLength || preventType(virtual, caret)) : virtual.length >= maxNumLength`, or if `maxValue != null && exceedsMaxValue(proposed)`. If not blocked, set `pendingKeyInsert = proposed`.
  5. The existing navigation/Ctrl/Cmd allow-list, unchanged.
  6. `validNegative`: allow and set `pendingKeyInsert`.
  7. `.` with `maxDecimals > 0`: the existing three conditions, evaluated on `virtual`/`caret`.
  8. Otherwise `preventDefault`.
- **`onKeyUp`:**
  - Add a guard: return if `composing || (e as any).isComposing`.
  - Set `pendingKeyInsert = null`.
  - For the auto-decimal, capture the caret first, write via `writeElementValue(newVal, caret >= integerCount ? caret + 1 : caret)`, then emit as today.
- **`onPaste`:** `preventDefault`; `text = event.clipboardData ? event.clipboardData.getData('text/plain') : ''`; then `insertExternalText(text)`.
- **`onDrop`:** `preventDefault`; `text = event.dataTransfer ? event.dataTransfer.getData('text') : ''`; `el.focus()`; then `insertExternalText(text)`. Keep inserting at the current selection; a precise drop point (`caretRangeFromPoint`) is out of scope.
- **New HostListeners** (`$event` typed `any`, because TS 3.5 has no `InputEvent` typing):
  - `@HostListener('beforeinput', ['$event']) onBeforeInput(e)`
  - `@HostListener('input', ['$event']) onInput(e)`
  - `@HostListener('compositionstart') onCompositionStart()`
  - `@HostListener('compositionend') onCompositionEnd()`
- **Untouched:** `ngAfterViewChecked`, `onBlur`, `onFocus`, `init`, `DecimalPipe` providers, inputs, outputs, selector.
- **Style:** new and changed lines use single quotes and `const` so they're lint-clean. No sweep of untouched lines.

**`projects/numeric-formatter/src/lib/numeric-formatter.directive.spec.ts`:** new file (see §5).

**`projects/numeric-formatter/karma.conf.js`:** add `customLaunchers: { ChromeHeadlessNoSandbox: { base: 'ChromeHeadless', flags: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] } }`. Keep `browsers: ['Chrome']` as the default. No new dependency: `karma-chrome-launcher` 2.2 already ships `ChromeHeadless`.

**Root `package.json`:** optionally add a script, `"test:ci": "ng test --watch=false --browsers=ChromeHeadlessNoSandbox"`. No dependency changes.

**`README.md`:** optional changelog line under a new heading (e.g. "Unreleased: fixed paste/drop validation, IME input, selection editing"). Don't bump `projects/numeric-formatter/package.json` without the maintainer's decision.

Not touched: module, `public-api.ts`, the service, `angular.json`, tsconfigs.

## 4. Edge cases and interactions

| Item | Decision |
|---|---|
| `minDecimals > 0` auto-decimal in `onKeyUp` | Stays, but caret is now preserved and it's skipped while composing (both required by HIGH-2/3). The lenient grammar allows the transient no-dot state of `maxNumLength - 1` characters. |
| `onFocus` comma stripping | Unchanged. Its selection restore after stripping commas is slightly off, but that's pre-existing and not HIGH. |
| `onBlur` formatting / `minValue` clamp / `toFixed` | Unchanged. |
| `ngAfterViewChecked` | Unchanged. It doesn't write while `onType` is true, so it doesn't interfere with the new handlers. |
| `e.key === ""` / undefined | Changes: passed through without mutation, and validated by `input`. |
| `Process` / `Unidentified` / `Dead` / keyCode 229 | Changes: passed through; composition and the `input` net validate. A dead key followed by a digit producing `´5` gets reverted. |
| Ctrl/Cmd + A/C/V/X | Unchanged. |
| Ctrl/Cmd + Z/Y | Stays **blocked** by `keydown`, as today (out of scope). Menu or context-menu undo (`historyUndo`) now goes through `reconcileInput`. Programmatic writes via `writeElementValue` are now rarer (allowed keys aren't written programmatically), so native undo works better than before. |
| Ctrl + digit (tab switching) | Still runs through the digit path, as today. Not in scope; note it. |
| Backspace/Delete producing `.5` or out-of-range values | Deliberately not reverted (preserves current behaviour). Pin it with a test so the later phase changes it consciously. |
| Paste rejected by `minValue` (e.g. the first digit of `15` when `minValue` is 10) | Existing behaviour, kept. |
| `type="number"` hosts | `selectionStart` is null there. New helpers guard against it; `onFocus` would already throw today, so this isn't a regression. |
| IE11 (Angular 8 target) | No `beforeinput`, so the snapshot comes from `keydown`. `isComposing` is undefined (falsy). Everything used exists in IE11. |
| Locale decimal comma / numpad `,` | Out of scope (locale phase). |

## 5. Test plan

**File:** `projects/numeric-formatter/src/lib/numeric-formatter.directive.spec.ts`. `src/test.ts` picks it up automatically via `require.context`.

**TestBed setup:**
- `imports: [FormsModule, NumericFormatterModule]`, `declarations: [HostComponent]`.
- Host template: `<input numericformatter [(ngModel)]="value" [maxNumLength]="maxNumLength" [minDecimals]="minDecimals" [maxDecimals]="maxDecimals" [displaySeperator]="displaySeperator" [maxValue]="maxValue" [minValue]="minValue" [allowNegative]="allowNegative">`.
- Host defaults equal the directive defaults. Each test sets the host fields **before** the first `detectChanges()`, because `init()` runs in `ngOnInit`.
- Wrap tests in `fakeAsync`; call `fixture.detectChanges(); tick();` after model writes (NgModel writes are async).
- Get the directive with `fixture.debugElement.query(By.directive(NumericFormatterDirective)).injector.get(NumericFormatterDirective)`, and spy with `spyOn(dir.ngModelChange, 'emit').and.callThrough()`.
- TestBed attaches the fixture to `document.body`, so `input.focus()` works in headless Chrome. Assert `document.activeElement === input` in the focus helper.

**Helpers** (in the spec):
- `focus(input)`: `input.focus()`, then `fixture.detectChanges()`.
- `select(input, s, e)`: `input.setSelectionRange(s, e)`.
- `key(input, k, opts?)`:
  1. Build `new KeyboardEvent('keydown', {key: k, bubbles: true, cancelable: true, ctrlKey, metaKey})` and dispatch it.
  2. If `!ev.defaultPrevented`, **simulate the browser default using the selection read after the handler ran** (this is what reproduces `149` on the old code): dispatch `beforeinput` via `new (window as any).InputEvent('beforeinput', {inputType: 'insertText', data: k, bubbles: true, cancelable: true})`; then `input.setRangeText(k, selStart, selEnd, 'end')` (or splice + `setSelectionRange` if typing is missing); then dispatch `input` with the same init.
  3. Dispatch `keyup`.
  4. Return `ev.defaultPrevented`.
  - Skip the default simulation for non-printable keys.
- `typeText(input, '123')`: calls `key()` for each character.
- `paste(input, text)`: `const dt = new DataTransfer(); dt.setData('text/plain', text); const ev = new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true});` then dispatch. If `ev.clipboardData` is null, fall back to `Object.defineProperty(ev, 'clipboardData', {value: dt})`.
- `drop(input, text)`: same, using `new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true})`. `getData('text')` maps to `text/plain`.
- `compose(input, finalValue, valid?)`: `compositionstart` (`new CompositionEvent(...)`); set `input.value`; dispatch `input` with `{isComposing: true, inputType: 'insertCompositionText'}`; then `compositionend`.
- To fake keyCode 229: `Object.defineProperty(ev, 'keyCode', {get: () => 229})`, since Chrome ignores `keyCode` in the init dict.
- Assert three things separately: `input.value` (DOM), `host.value` after `tick()` (model), and the emit spy (directive output).

**Regression cases** (must pass before *and* after the fix):
- **R1.** Type `123` → DOM `123`, model `'123'`.
- **R2.** `maxNumLength` 4, `maxDecimals` 0: `1234` then `5` → prevented, stays `1234`.
- **R3.** `maxDecimals` 2: `12.34` then `5` → prevented.
- **R4.** `.` at index 0 → prevented. A second `.` → prevented.
- **R5.** `maxNumLength` 10, `minDecimals` 3: type `1234567` → DOM `123456.7`, emitted `123456.7`.
- **R6.** `displaySeperator`, model `1234567.5` → DOM `1,234,567.5`, model still the number `1234567.5`. Focus → `1234567.5`. Blur → `1,234,567.5`.
- **R7.** `maxValue` 100: `10` then `1` → prevented; `10` then `0` → `100`.
- **R8.** `minValue` 10: type `5`, `detectChanges`, blur → model `'10'`.
- **R9.** `allowNegative`: `-` at 0 → `-5`; `-` at caret 1 → prevented. With `allowNegative` false, `-` → prevented.
- **R10.** `minDecimals` 2, no separator: type `5`, blur → model `'5.00'`.
- **R11.** Ctrl+A/C/V/X and Backspace/Arrow/Tab → not prevented. `a` and space → prevented.
- **R12.** Paste `"  42\n"` → `42` (the 1.2.1 fix).
- **R13.** `maxNumLength` 4, full `1234`, select all, type `5` → `5` (the 1.2.3 fix).
- **R14.** Valid drop `42` → DOM `42`, emitted `42`.

**HIGH-1 cases** (fail on the current code), with `maxNumLength` 10 and `maxDecimals` 2 unless stated:
- **P1–P4.** Paste `0x10`, `.5`, `5.`, `+5` into an empty field → `defaultPrevented`, no emit, DOM `''`.
- **P5.** Drop `1e4` → rejected.
- **P6.** Paste `.123456789` → rejected.
- **P7.** Paste `12,34` → rejected.
- **P8.** Paste `1,234,567` → emitted `1234567`, DOM `1234567`.
- **P9.** `12` with caret at 1, paste `34` → DOM `1342`, `selectionStart` 3, emitted `1342`.
- **P10.** `1234`, select [1,3], paste `9` → `194`, caret 2.
- **P11.** `maxNumLength` 5, `maxDecimals` 100: paste `1234.56` → rejected (total length).
- **P12.** `-5`: rejected without `allowNegative`, accepted with it.
- **P13.** Paste `１２` → `12`.
- **P14.** `maxValue` 100: paste `101` → rejected.

**HIGH-2 cases:**
- **I1.** Keydown `Process`, `Unidentified`, `Dead`, `''`, and keyCode 229 → not prevented. DOM unchanged by keydown (including with a selection in `1234`).
- **I2.** `compose('12')` → DOM `12`, model `'12'`.
- **I3.** `compose('1a')` → reverted to `''`, emit `''`.
- **I4.** Soft keyboard: keydown `Unidentified` → `beforeinput` `insertText` `a` → DOM `a` → `input` → reverted to the previous value; the emit spy gets the previous value.
- **I5.** Autofill, `maxValue` 100, model `'5'`: set DOM to `99999` and dispatch only `input` → reverted to `5`, model `'5'`.
- **I6.** `minDecimals` 3, composing with DOM `1234567`: `keyup` with `isComposing` → no `.` inserted.
- **I7.** Pin current behaviour: `99.5` with `maxValue` 100, Backspace over `.` (`deleteContentBackward`) → `995` is kept.

**HIGH-3 cases:**
- **S1.** `1234`, select [1,3], type `9` → `1934`, caret 2, model `'1934'`. The old code gives `149`.
- **S2.** `maxNumLength` 4, same edit → `1934`.
- **S3.** `100` with `maxValue` 500, select [0,1]: `9` → prevented, stays `100`; `4` → `400`.
- **S4.** `minDecimals` 3, `maxNumLength` 10: `123456`, caret 2, type `9` → DOM `129345.6`, caret 3, emitted `129345.6`.
- **S5.** `1234`, `maxDecimals` 2, select [2,4], type `.` → `12.`.

**Running headless in this container:**
```
NODE_OPTIONS=--openssl-legacy-provider \
CHROME_BIN=/opt/hermes/tools/chromium-1254/chrome-linux64/chrome \
npx ng test --watch=false --browsers=ChromeHeadlessNoSandbox --progress=false
```
Recommended order: write the spec first and confirm the P/I/S cases fail on the current directive. Then implement the fix; everything should pass, including the service spec.

## 6. Risks and verification

**Risks:**
- **The lenient grammar must be a superset of every state keydown can produce.** If it isn't, typing gets reverted. The `pendingKeyInsert` fast path is the guard, and R1–R13 plus S4 exercise it.
- **Listener order with `DefaultValueAccessor`.** Handled by emitting on every DOM change we make. Watch for double emissions of the same value; they're harmless, but tests shouldn't assert exact call counts where both paths fire.
- **Composition event order differs by browser.** Chrome is covered by the tests. Firefox's order relies on `reconcileInput` being idempotent; check it manually if possible.
- **Behaviour changes users may notice:**
  - pastes over `maxNumLength` are now rejected
  - `12,34` is rejected
  - hex/exponent/leading-`+` input is rejected
  - select-all followed by `-` now works
  
  List all of these in the changelog.
- **Safari:** `setSelectionRange` on an unfocused element can steal focus, hence the `activeElement` guard.
- **Synthetic events don't fully reproduce browser default actions,** which is why the helpers simulate them. Do one manual check in a real browser: an IME (e.g. Japanese or Pinyin), Android Gboard, and paste into the middle of the value.

**Verification commands** (expected results):
1. `NODE_OPTIONS=--openssl-legacy-provider npm run build` → "Built Angular Package!" with no TS errors. Then `grep` `dist/numeric-formatter/lib/numeric-formatter.directive.d.ts`: the `@Input`/`@Output` names and selector should be unchanged.
2. The headless test command above → all specs SUCCESS (about 40 directive cases plus 1 service), 0 failed.
3. `npx ng lint` → no new errors. Baseline is 77 on untouched lines. Check with `npx ng lint 2>&1 | grep -c ERROR` (≤ 77) and confirm no ERROR line points to the new spec or to changed line ranges in `git diff`.
4. `git diff --stat` → only the directive, the new spec, `karma.conf.js`, and optionally `package.json` scripts and `README.md`.