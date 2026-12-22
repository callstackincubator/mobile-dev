import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sourcePatch } from "./baguette-source-patch.mjs";

const replaceOnce = sourcePatch("media stream link");

// A phone's media stream is newer CoreDevice API than the rest, and CoreDevice is installed apart
// from Xcode, so some build Macs don't export it. Backports upstream dc023251: weak-link those
// symbols, leave them for dyld, and report CoreDevice unavailable when they did not resolve.
const constructor = "$s10CoreDevice20MediaStreamFunctionsV6deviceAcA06RemoteB0C_tcfC";
const supportInfo = "$s10CoreDevice20MediaStreamFunctionsV05mediaD11SupportInfoAA0bcD0V0gH8ResponseVvg";
const start = "$s10CoreDevice20MediaStreamFunctionsV05startcD04withAA0bcD0V13StartResponseVAG0H7RequestV_tYaKF";
const symbols = [constructor, supportInfo, `${supportInfo}Tu`, start, `${start}Tu`];

export function weakLinkMediaStreamPackage(manifest) {
  return replaceOnce(manifest,
    `    "-F", universalHIDHome, "-Xlinker", "-weak_framework", "-Xlinker", "UniversalHID",
])] : []`,
    `    "-F", universalHIDHome, "-Xlinker", "-weak_framework", "-Xlinker", "UniversalHID",
] + ${JSON.stringify(symbols)}.flatMap { ["-Xlinker", "-U", "-Xlinker", "_" + $0] })] : []`);
}

export function weakLinkMediaStream(framework) {
  for (const symbol of [constructor, supportInfo, start]) {
    framework = replaceOnce(framework, `@_silgen_name("${symbol}")`, `@_weakLinked @_silgen_name("${symbol}")`);
  }
  return replaceOnce(framework,
    "              CoreDeviceFramework.valueSize(functions) <= MemoryLayout<MediaStreamFunctionsWords>.size\n",
    `              CoreDeviceFramework.valueSize(functions) <= MemoryLayout<MediaStreamFunctionsWords>.size,
              CoreDeviceFramework.symbol("${constructor}") != nil,
              CoreDeviceFramework.symbol("${supportInfo}Tu") != nil,
              CoreDeviceFramework.symbol("${start}Tu") != nil
`);
}

export async function addMediaStreamWeakLinking(source) {
  const manifestPath = join(source, "Package.swift");
  await writeFile(manifestPath, weakLinkMediaStreamPackage(await readFile(manifestPath, "utf8")));
  const frameworkPath = join(source, "Sources/Baguette/Infrastructure/CoreDevice/Kit/CoreDeviceFramework.swift");
  await writeFile(frameworkPath, weakLinkMediaStream(await readFile(frameworkPath, "utf8")));
}
