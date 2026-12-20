// Which hosts the browser the agents share may reach.

import { BlockList, isIP } from "node:net";

// The addresses of this computer, its networks and no one in particular.
const INSIDE = new BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) INSIDE.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) INSIDE.addSubnet(address, bits, "ipv6");

/** Whether a host, as an address names one, is on the public web: not this computer, nor anything on its own networks. */
export function isPublicHost(host: string): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const version = isIP(name);
  if (version) return !INSIDE.check(name, version === 4 ? "ipv4" : "ipv6");
  return name.includes(".") && !/\.(localhost|local|internal|lan|home\.arpa)$/.test(name);
}
