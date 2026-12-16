    func foregroundPid() throws -> Int32? {
        try Self.onTranslatorQueue { try foregroundPidOnTranslatorQueue() }
    }

    private func foregroundPidOnTranslatorQueue() throws -> Int32? {
        guard Self.isAvailable, let translator = AXPTranslatorBridge.translator else {
            throw ForegroundFailure(cause: .bridgeUnavailable, message: "Simulator accessibility bridge is unavailable")
        }
        guard let device = resolveDevice() else {
            throw ForegroundFailure(cause: .deviceNotFound, message: "Selected simulator not found")
        }
        let token = UUID().uuidString
        let now = Date()
        let deadline = now.addingTimeInterval(Self.xpcTimeoutSeconds)
        AXPTranslatorBridge.dispatcher.register(device: device, token: token, deadline: deadline)
        defer { AXPTranslatorBridge.dispatcher.unregister(token: token) }
        guard let translation = Self.foregroundApplication(translator: translator, token: token) else {
            if AXPTranslatorBridge.dispatcher.didTimeOut(token: token) {
                throw ForegroundFailure(cause: .queryTimeout, message: "Simulator foreground request timed out")
            }
            throw ForegroundFailure(cause: .foregroundUnavailable, message: "Simulator did not return a foreground application")
        }
        let selector = NSSelectorFromString("pid")
        guard translation.responds(to: selector),
              let value = translation.value(forKey: "pid") as? NSNumber else {
            throw ForegroundFailure(cause: .unsupportedResponse, message: "Simulator returned an unsupported foreground application")
        }
        let pid = value.int32Value
        guard pid > 0 else { return nil }
        return pid
    }

    private static func foregroundApplication(translator: NSObject, token: String) -> NSObject? {
        let selector = NSSelectorFromString("frontmostApplicationWithDisplayId:bridgeDelegateToken:")
        guard translator.responds(to: selector),
              let imp = class_getMethodImplementation(type(of: translator), selector) else {
            logErr("[ax] -frontmostApplicationWithDisplayId:bridgeDelegateToken: not found")
            return nil
        }
        typealias Fn = @convention(c) (AnyObject, Selector, UInt32, AnyObject) -> AnyObject?
        return unsafeBitCast(imp, to: Fn.self)(translator, selector, 0, token as NSString) as? NSObject
    }

