# Desktop, accessibility and language checks

Results from 12 December 2026 cover the development build after RC2. The [RC2 validation matrix](0.9.0-rc.2-validation-matrix.md) is the record for the published prerelease. Stable promotion remains blocked.

## Repeat the automated checks

```bash
npm ci --strict-peer-deps --engine-strict
npm run check
npm run test:coverage
npm run build
npm run fixtures:release
npx playwright install chromium firefox webkit
npm run test:accessibility -- chromium firefox webkit
npm run test:languages -- chromium firefox webkit
npm run test:input -- chromium
```

The two new suites accept `chrome` and `msedge` when those browsers are installed. Each uses a fresh browser context with a local preview. The language suite closes the server before offline reloads. The input suite uses Chromium-specific touch simulation.

## Desktop results

| Browser on macOS | Verified workflow |
| --- | --- |
| Chrome 158 and Edge 159 | Used the native Open panel to select the generated three-layer PSD. Saved a project, created a blank document and reopened the JSON with the native Load panel. A second save matched the original layers, embedded pixels, masks and active layer. |
| Firefox 162 | Switched all seven languages, checked Arabic direction and restored the chosen language on reload. Imported the three-layer PSD and compared project saves before and after reload, including the mask. Exported a valid 12 × 10 PNG. Added a layer, waited for the autosave checkpoint and restored all four layers after reload. File selection was automated. |
| Chromium, Chrome, Edge and Playwright WebKit | Passed the keyboard and seven-language suites, including offline reloads. On this Mac, WebKit needed Option+Tab for intermediate controls. Tab and Shift+Tab still wrapped at dialog edges. |
| Chromium and Chrome | Passed keyboard rename and simulated touch checks at 320 × 720 and 390 × 844. |

Use the generated `release-fixtures/layered-12x10.psd` to repeat the native picker workflow in a temporary profile. Confirm the three layers and mask survive **Open → Save → New → Load → Save**. Compare the layer records in the two JSON downloads, including the active layer identifier. The save timestamp can change.

## Keyboard access

- The desktop suite checks visible focus, the skip link, a keyboard-created 120 × 100 document, layer order in both directions and focus on mask controls.
- It exercises New, Resize, Export, Print, Batch and manual recovery. It checks accessible names, modal boundaries, Escape and return focus. Both Enter and Space activate the Batch file picker.
- Component tests cover focus after controls disappear or become unavailable, cancellation of crop, dialog isolation, physical letter mapping for Arabic and Devanagari input, and the single-letter shortcut preference. Simulated keys cannot verify a physical layout or input method.

A separate Chromium scan with axe-core 4.14.1 covered 23 states, including the empty editor, a loaded layer, seven dialogs, six tool panels, the seven languages and a narrow Arabic layout. The initial scan flagged label mismatches, small controls, a missing heading and dialog contrast. The repeat reported zero violations for the configured WCAG A and AA rules through 2.2 and best-practice rules. The scan was a local diagnostic. The regular CI jobs run the keyboard and language suites.

## All seven languages

The English, Spanish, French, Portuguese, Hindi, Swahili and Arabic catalogs each contained 278 keys in this desktop run. The [PSD import checks](project-compatibility.md) subsequently added two localized notices to each catalog. Tests check the key sets and substitution parameters. The browser suite compares rendered controls with their catalog entries, validates document title, language and direction, and exercises the inspector and dialogs at 1366 × 850 and 320 × 720. Arabic mirrors the inspector. Each language can be selected and reloaded after the local server stops.

## Remaining checks

Test a screen reader with the editor, dialogs and recovery chooser. Have fluent reviewers check terminology and instructions in context for each language. See the [follow-up on public projects](project-compatibility.md). Repeat the workflows with a native Firefox picker, physical printers and input devices. Real iOS Safari and Android Chrome, deployment-origin upgrades and OS shortcut launches are still open. Playwright WebKit and simulated touch do not establish device behavior.
