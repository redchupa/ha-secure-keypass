/**
 * Emergency kit actions (M5): print the sheet from the frame, or save it as
 * an HTML file. Printing appends the sheet to the document and hides the app
 * with print CSS (frame.css), so only the sheet reaches the printer.
 */
import type { FrameController } from '../controller';
import { buildKit, kitDocument, kitElement, type KitSheet } from '../emergency-kit';
import type { T } from './shared';

export function kitSheet(controller: FrameController, t: T, lang: string): KitSheet {
  return buildKit(controller.emergencyKitFacts(), t, lang);
}

export function printKit(sheet: KitSheet): void {
  document.querySelectorAll('.print-kit').forEach((element) => element.remove());
  const element = kitElement(sheet);
  document.body.append(element);
  document.documentElement.classList.add('printing-kit');
  const done = (): void => {
    element.remove();
    document.documentElement.classList.remove('printing-kit');
  };
  window.addEventListener('afterprint', done, { once: true });
  try {
    window.print();
  } catch {
    done();
  }
}

export function downloadKit(controller: FrameController, sheet: KitSheet): void {
  controller.downloadEmergencyKit(kitDocument(sheet));
}
