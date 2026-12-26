// Optional macOS text reader for locally pasted screenshots and PDF pages.
// Receives bytes on stdin. Neither files nor customer data leave this process.
import Foundation
import Vision
import PDFKit
import ImageIO
import AppKit

let data = FileHandle.standardInput.readDataToEndOfFile()
func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}
if CommandLine.arguments.last == "pdf" {
    guard let doc = PDFDocument(data: data), !doc.isLocked, doc.pageCount <= 80 else { exit(2) }
    var pages = [String]()
    var scanned = 0
    for n in 0..<doc.pageCount {
        guard let page = doc.page(at: n) else { exit(2) }
        var value = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if value.isEmpty {
            scanned += 1
            guard scanned <= 8, let img = page.thumbnail(of: NSSize(width: 1650, height: 2200), for: .mediaBox).cgImage(forProposedRect: nil, context: nil, hints: nil) else { exit(2) }
            value = try recognize(img)
        }
        if !value.isEmpty { pages.append("第\(n+1)页\n" + value) }
        if pages.joined().count > 60000 { exit(2) }
    }
    print(pages.joined(separator: "\n"))
} else {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil),
          let img = CGImageSourceCreateThumbnailAtIndex(src, 0, [
              kCGImageSourceCreateThumbnailFromImageAlways: true,
              kCGImageSourceCreateThumbnailWithTransform: true,
              kCGImageSourceThumbnailMaxPixelSize: 3500
          ] as CFDictionary) else { exit(2) }
    print(try recognize(img))
}
