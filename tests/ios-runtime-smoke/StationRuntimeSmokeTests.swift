import XCTest

final class StationRuntimeSmokeTests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testCleanInstallLeavesStartupForActionableConnectionState() throws {
        let app = XCUIApplication(bundleIdentifier: "io.kontourai.station")
        addTeardownBlock {
            let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            attachment.name = "station-ios-final-state"
            attachment.lifetime = .keepAlways
            self.add(attachment)
            app.terminate()
        }
        app.launch()

        // A hosted failure observed the notification sheet arrive after this
        // bounded probe initially missed it but before the following activation
        // settled. Reacquire Station only after a sheet actually disappears.
        if dismissSystemAlertIfPresent() {
            app.activate()
        }

        // The welcome leads with the Camera app steps, then the inline code
        // card (first-run-09, #6048). Its heading is the startup receipt.
        let cameraSteps = app.staticTexts[
            "Scan the code on your computer with your phone’s Camera app"
        ]
        XCTAssertTrue(
            waitForElement(cameraSteps, budget: 90),
            "Station never exposed the fresh-phone welcome. Accessibility hierarchy:\n\(app.debugDescription)"
        )
        if dismissSystemAlertIfPresent() {
            app.activate()
        }
        XCTAssertTrue(cameraSteps.waitForExistence(timeout: 5))
        let appFrame = app.frame
        assertContained(cameraSteps.frame, within: appFrame, label: "Camera app steps")
        XCTAssertFalse(app.buttons["Toggle menu"].exists,
                       "The protected workspace must not mount before a Station is configured.")

        // The code card is inline, under the steps, with the real fields.
        let code = app.textFields["Pairing code"]
        let cardAddress = app.textFields["Station address"]
        XCTAssertTrue(code.exists, "The inline code card has no Pairing code field. Accessibility hierarchy:\n\(app.debugDescription)")
        XCTAssertTrue(cardAddress.exists)
        XCTAssertGreaterThan(code.frame.minY, cameraSteps.frame.minY,
                             "The code card must follow the Camera app steps.")
        assertContained(code.frame, within: appFrame, label: "Pairing code")
        assertContained(cardAddress.frame, within: appFrame, label: "card Station address")
        let stepsFrame = cameraSteps.frame
        XCTAssertTrue(scrollUntilHittable(cardAddress, in: app))
        cardAddress.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        // The notification sheet can also win the race with this first tap
        // (#1174); reacquire Station only if a sheet actually went away.
        if dismissSystemAlertIfPresent() {
            app.activate()
        }
        // The first keyboard's slide-to-type introduction can cover the
        // focused field; it is the simulator's, not Station's.
        dismissTypingIntroIfPresent(in: app)
        XCTAssertTrue(cardAddress.isHittable,
                      "The focused Station address is covered. Accessibility hierarchy:\n\(app.debugDescription)")
        assertContained(cardAddress.frame, within: appFrame, label: "focused card Station address")
        assertContained(cameraSteps.frame, within: appFrame, label: "focused Camera app steps")
        XCTAssertEqual(cameraSteps.frame.origin.x, stepsFrame.origin.x, accuracy: 1)
        XCTAssertEqual(cameraSteps.frame.width, stepsFrame.width, accuracy: 1)
        dismissKeyboardIfPresent(in: app)

        // The quieter routes sit below the card: Station's own scanner and
        // nearby Stations, at a touch-target size, then the overflow.
        let scan = app.buttons["Scan a QR code"]
        let nearby = app.buttons["Find nearby Stations"]
        XCTAssertTrue(scrollUntilHittable(nearby, in: app),
                      "The welcome never scrolled its other routes into view. Accessibility hierarchy:\n\(app.debugDescription)")
        assertVisibleAction(scan, within: appFrame, label: "Scan a QR code")
        assertVisibleAction(nearby, within: appFrame, label: "Find nearby Stations")

        // No code or request is submitted. Address-based setup is a separate
        // route: More ways to connect, then Manage Stations.
        // WebKit exposes an aria-haspopup="menu" button as a generic element,
        // not an XCUIElement button, so look it up by label alone.
        let moreWays = app.descendants(matching: .any)["More ways to connect"].firstMatch
        let connect = app.descendants(matching: .any)["Manage Stations"].firstMatch
        XCTAssertTrue(
            tap(moreWays, until: connect, budget: 20),
            "More ways to connect did not offer Manage Stations. Accessibility hierarchy:\n\(app.debugDescription)"
        )
        connect.tap()
        let connectStation = app.buttons["Connect a Station"]
        if !connectStation.waitForExistence(timeout: 2) {
            if dismissSystemAlertIfPresent() {
                app.activate()
            }
        }
        XCTAssertTrue(
            tap(connect, until: connectStation, budget: 20),
            "Station manager did not expose Connect a Station. Accessibility hierarchy:\n\(app.debugDescription)"
        )

        // The welcome's code card also has a "Station address" field. The
        // dialog renders after it in the document, so its field is the last.
        let title = app.staticTexts["Connect a Station"]
        XCTAssertTrue(
            tap(connectStation, until: title, budget: 20),
            "Station setup did not open. Accessibility hierarchy:\n\(app.debugDescription)"
        )
        let addresses = app.textFields.matching(
            NSPredicate(format: "label == %@", "Station address")
        )
        let address = addresses.element(boundBy: max(0, addresses.count - 1))
        XCTAssertTrue(address.exists, "Station setup address input did not appear. Accessibility hierarchy:\n\(app.debugDescription)")

        assertContained(
            address.frame,
            within: appFrame,
            label: "Station address"
        )

        XCTAssertTrue(title.exists)
        assertContained(title.frame, within: appFrame, label: "Connect a Station")
        let titleFrameBeforeAddressFocus = title.frame
        address.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))

        assertContained(title.frame, within: appFrame, label: "focused Connect a Station")
        assertContained(
            address.frame,
            within: appFrame,
            label: "focused Station address"
        )
        XCTAssertEqual(
            title.frame.origin.x,
            titleFrameBeforeAddressFocus.origin.x,
            accuracy: 1,
            "Focusing the address field shifted the Station setup surface horizontally."
        )
        XCTAssertEqual(
            title.frame.width,
            titleFrameBeforeAddressFocus.width,
            accuracy: 1,
            "Focusing the address field changed the Station setup surface scale."
        )
    }

    // A native tap acknowledgement is not a WebView dismissal receipt.
    // Preserve the exact disappearance outcome with at most two hittable taps.
    private func dismissSurface(_ close: XCUIElement, untilGone target: XCUIElement) -> Bool {
        for attempt in 1...2 {
            if !target.exists { return true }
            guard close.exists && close.isHittable else { return !target.exists }
            XCTContext.runActivity(named: "Surface close attempt \(attempt)") { _ in
                close.tap()
            }
            if target.waitForNonExistence(timeout: 5) { return true }
        }
        return !target.exists
    }

    /// A native tap can be acknowledged without the intended WebView transition.
    /// Accessibility hittability is not a receipt that a DOM handler committed.
    /// A single `waitForExistence` afterwards can only observe the absence —
    /// it cannot separate "the handler was not ready" from "this surface never
    /// opens", and both read as a failing assertion. #1174 recorded that twice
    /// on changes causally unrelated to the surface under test (a merge plus a
    /// removed import; an `@ai-sdk/provider-utils` bump), each going green on
    /// a same-commit re-run.
    ///
    /// Re-tapping only while the target is still absent preserves what the
    /// assertion proves: the caller still fails if the surface genuinely never
    /// opens, because the final answer is the same existence check. The wait
    /// between taps is sliced for the reason `waitForElement` documents.
    ///
    /// The source is re-tapped at most `maxTaps` times, and only while it is
    /// still hittable — once the surface has advanced past it, the target alone
    /// decides. That bounds this to a recovery rather than a tap loop.
    private func tap(
        _ source: XCUIElement,
        until target: XCUIElement,
        budget: TimeInterval,
        maxTaps: Int = 2
    ) -> Bool {
        let deadline = Date().addingTimeInterval(budget)
        var taps = 0
        while true {
            let remaining = deadline.timeIntervalSinceNow
            if remaining <= 0 {
                return target.exists
            }
            if target.waitForExistence(timeout: min(5, remaining)) {
                return true
            }
            guard taps < maxTaps, source.isHittable else {
                return target.exists
            }
            source.tap()
            taps += 1
        }
    }

    /// One `waitForExistence(timeout: 30)` is not a 30-second wait on a slow
    /// hosted simulator: each poll is a full accessibility snapshot of the
    /// WKWebView, and a single snapshot has been observed to stall for 25 s,
    /// so the wait overruns its own timeout inside a handful of polls and then
    /// reports false while the very next snapshot (the failure dump) shows the
    /// button present. Waiting in short slices re-queries the element each
    /// time, so a stalled poll expires and a fresh snapshot decides.
    ///
    /// `budget` bounds when the last slice may START, not the wall clock: a
    /// slice can still overrun its own timeout by one stalled snapshot, so
    /// the worst case is `budget` plus one stall. No query runs after the
    /// deadline, and an app that never exposes the control still fails here.
    ///
    /// Not startup-specific. The stall is a property of snapshotting this
    /// WKWebView, so every bounded wait in this test is exposed to it — #1174
    /// recorded the Add-Station name field's ten-second wait reporting false
    /// after the preceding taps had all succeeded, which is that shape one
    /// surface later.
    private func waitForElement(_ element: XCUIElement, budget: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(budget)
        while true {
            let remaining = deadline.timeIntervalSinceNow
            if remaining <= 0 {
                return false
            }
            if element.waitForExistence(timeout: min(10, remaining)) {
                return true
            }
        }
    }

    /// A fresh simulator's first keyboard shows a one-time slide-to-type
    /// introduction over itself, which can cover a focused field near the
    /// keyboard. It appears shortly after the keyboard, so wait briefly.
    private func dismissTypingIntroIfPresent(in app: XCUIApplication, wait: TimeInterval = 2) {
        let intro = app.otherElements["UIContinuousPathIntroductionView"]
            .buttons["Continue"]
        if (intro.exists || (wait > 0 && intro.waitForExistence(timeout: wait))) && intro.isHittable {
            intro.tap()
            _ = intro.waitForNonExistence(timeout: 2)
        }
    }

    /// Closes the keyboard so controls below it can be tapped again. A fresh
    /// simulator's first keyboard shows a one-time slide-to-type introduction
    /// over itself, so that goes first. WKWebView's Previous/Next/Done
    /// accessory bar is not always exposed as a toolbar, so Done is looked up
    /// as any button; failing that, a tap above the keyboard blurs the field.
    /// If the keyboard still stays, the next hittability check says so.
    private func dismissKeyboardIfPresent(in app: XCUIApplication) {
        guard app.keyboards.count > 0 else { return }
        dismissTypingIntroIfPresent(in: app, wait: 0)
        let toolbarDone = app.toolbars.buttons["Done"]
        let accessoryDone = app.buttons.matching(
            NSPredicate(format: "label == %@", "Done")
        ).firstMatch
        if toolbarDone.exists && toolbarDone.isHittable {
            toolbarDone.tap()
        } else if accessoryDone.exists && accessoryDone.isHittable {
            accessoryDone.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        }
        _ = app.keyboards.firstMatch.waitForNonExistence(timeout: 2)
    }

    /// The welcome is taller than the screen, so a control below the fold is
    /// not hittable until the page scrolls. Swipe up at most `maxSwipes`
    /// times, stopping as soon as the element can be tapped.
    private func scrollUntilHittable(
        _ element: XCUIElement,
        in app: XCUIApplication,
        maxSwipes: Int = 4
    ) -> Bool {
        for _ in 0..<maxSwipes {
            if element.exists && element.isHittable { return true }
            app.swipeUp()
        }
        return element.exists && element.isHittable
    }

    /// Uses one two-second budget for both discovery and dismissal so probing
    /// for a late sheet cannot extend the surrounding smoke-test timeout.
    private func dismissSystemAlertIfPresent() -> Bool {
        let deadline = Date().addingTimeInterval(2)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let alert = springboard.alerts.firstMatch
        guard alert.waitForExistence(timeout: deadline.timeIntervalSinceNow) else {
            return false
        }

        var dismissalButton: XCUIElement?
        for label in ["Don’t Allow", "Don't Allow"] {
            let deny = alert.buttons[label]
            if deny.exists {
                dismissalButton = deny
                break
            }
        }
        if dismissalButton == nil, alert.buttons.firstMatch.exists {
            dismissalButton = alert.buttons.firstMatch
        }
        guard let dismissalButton else {
            return false
        }

        dismissalButton.tap()
        let remaining = deadline.timeIntervalSinceNow
        if remaining <= 0 {
            return !alert.exists
        }
        return alert.waitForNonExistence(timeout: remaining)
    }

    private func assertVisibleAction(_ element: XCUIElement, within container: CGRect, label: String) {
        assertContained(element.frame, within: container, label: label)
        XCTAssertGreaterThanOrEqual(element.frame.height, 44, "\(label) is below the mobile touch-target floor.")
        XCTAssertGreaterThanOrEqual(element.frame.minY, container.minY)
        XCTAssertLessThanOrEqual(element.frame.maxY, container.maxY)
    }

    private func assertContained(_ frame: CGRect, within container: CGRect, label: String) {
        XCTAssertGreaterThanOrEqual(
            frame.minX,
            container.minX - 1,
            "\(label) moved left of the app viewport after iOS focus zoom."
        )
        XCTAssertLessThanOrEqual(
            frame.maxX,
            container.maxX + 1,
            "\(label) moved right of the app viewport after iOS focus zoom."
        )
    }
}
