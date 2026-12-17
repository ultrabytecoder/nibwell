import { describe, expect, it, vi } from "vitest";
import { pdfBaseTitle, printDocumentAsPdf } from "$lib/utils/pdf-export";

describe("pdf-export", () => {
  it("strips the final extension for the default PDF title", () => {
    expect(pdfBaseTitle("report.md")).toBe("report");
    expect(pdfBaseTitle("archive.tar.gz")).toBe("archive.tar");
    expect(pdfBaseTitle("README")).toBe("README");
    expect(pdfBaseTitle(".gitignore")).toBe(".gitignore");
    expect(pdfBaseTitle("   ")).toBe("document");
  });

  it("sets document.title during window.print() and restores it on afterprint", () => {
    document.title = "Nibwell — Markdown Editor";
    let titleDuringPrint = "";
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {
      titleDuringPrint = document.title;
    });

    printDocumentAsPdf("design-doc.md");

    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(titleDuringPrint).toBe("design-doc");

    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe("Nibwell — Markdown Editor");
    printSpy.mockRestore();
  });
});
