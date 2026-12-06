/** Every IANA zone this runtime knows, with UTC first. Server-side; passed to <TimezoneSelect>. */
export function listTimeZones(): string[] {
  const zones = Intl.supportedValuesOf("timeZone");
  return zones.includes("UTC") ? zones : ["UTC", ...zones];
}
