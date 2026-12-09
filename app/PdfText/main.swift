// Reads the text of a PDF, page by page, with Apple's PDFKit, for get_page_text.
//
//   pdftext <file>
//
// stdout: {"pages": ["text of page 1", ...]}. On failure: a plain sentence on stderr, exit 2.
// It reads the file it is given and nothing else.

import Foundation
import PDFKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(2)
}

let args = CommandLine.arguments
guard args.count == 2 else { fail("usage: pdftext <file>") }
guard let doc = PDFDocument(url: URL(fileURLWithPath: args[1])) else {
    fail("This file is not a PDF, or it could not be opened.")
}
if doc.isLocked && !doc.unlock(withPassword: "") {
    fail("This PDF is locked with a password.")
}
var pages: [String] = []
for i in 0..<doc.pageCount {
    pages.append(doc.page(at: i)?.string ?? "")
}
guard let data = try? JSONSerialization.data(withJSONObject: ["pages": pages], options: []) else {
    fail("The text could not be put into JSON.")
}
FileHandle.standardOutput.write(data)
