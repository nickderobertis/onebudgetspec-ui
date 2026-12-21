import { buildConsumer } from "./consumer";

/** Build the packed consumer once for the whole run. */
export default async function globalSetup(): Promise<void> {
  await buildConsumer();
}
