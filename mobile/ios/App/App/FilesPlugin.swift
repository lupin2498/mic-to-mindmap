import Capacitor
import Foundation
import UIKit

/// Plugin "M2MFiles": lưu hoặc chia sẻ file do giao diện web tạo ra (biên bản Markdown, sơ đồ SVG/PNG). Khung ứng dụng bỏ
/// qua liên kết tải về, nên thiếu plugin này thì bấm nút xuất không có gì xảy ra. Giao diện web gọi trong download()
/// (app/static/app.js).
///
/// save({name, type, data: base64}) -> {saved}: mở bảng Chia sẻ của iOS (có "Lưu vào Tệp"); người dùng đóng bảng thì
/// saved = false.
@objc(FilesPlugin)
public class FilesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "FilesPlugin"
    public let jsName = "M2MFiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]

    @objc func save(_ call: CAPPluginCall) {
        guard let text = call.getString("data"), let data = Data(base64Encoded: text) else {
            call.reject("Nội dung file không hợp lệ")
            return
        }
        // File của lần xuất trước chỉ dọn ở đây, không dọn khi bảng báo xong: người dùng chọn "Lưu vào Tệp" rồi hủy thì bảng
        // Chia sẻ có thể vẫn còn mở và cần file cho lần chọn sau.
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("m2m-export", isDirectory: true)
        let name = ((call.getString("name") ?? "") as NSString).lastPathComponent
        let url = folder.appendingPathComponent(name.isEmpty || name == "/" ? "mic-to-mindmap" : name)
        do {
            try? FileManager.default.removeItem(at: folder)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: url, options: .atomic)
        } catch {
            call.reject("Không tạo được file: \(error.localizedDescription)", "storage", error)
            return
        }
        DispatchQueue.main.async {
            self.share(url, call: call)
        }
    }

    private func share(_ url: URL, call: CAPPluginCall) {
        guard var top = bridge?.viewController else {
            call.reject("Không mở được bảng Chia sẻ")
            return
        }
        while let next = top.presentedViewController, !next.isBeingDismissed {
            top = next
        }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        // iPad: bảng này là ô nổi, không có chỗ neo thì iOS đóng ứng dụng
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = top.view
            popover.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
            popover.permittedArrowDirections = []
        }
        var answered = false
        sheet.completionWithItemsHandler = { _, completed, _, error in
            guard !answered else {
                return   // bảng còn mở và người dùng chọn tiếp: lệnh đã trả lời ở lần trước
            }
            answered = true
            if let error = error {
                call.reject("Không lưu được file: \(error.localizedDescription)", "storage", error)
            } else {
                call.resolve(["saved": completed])
            }
        }
        top.present(sheet, animated: true)
    }
}
