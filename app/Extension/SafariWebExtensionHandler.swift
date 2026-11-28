// The native half of the Safari Web Extension. Safari requires every web extension
// to live inside an app extension; this one only answers a version query. All of the
// real work happens in the extension's JavaScript and in the local bridge it talks to.

import Foundation
import SafariServices

@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey]
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: ["native": "claufari", "version": version, "echo": message ?? NSNull()]]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
