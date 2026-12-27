// The stand-in for the mqtt package that an app's bus tests take from the kit (src/testing/mqtt.ts).
import { describe, expect, it } from "vitest";
import { FakeBroker } from "../src/testing/mqtt.ts";

describe("the fake broker", () => {
  it("hands a publication to the clients whose filter matches: + one segment, # the rest", () => {
    const broker = new FakeBroker(), got: string[] = [];
    const client = broker.mqtt.connect("mqtt://127.0.0.1", { clientId: "a" });
    client.on("message", (topic: string, payload: Buffer) => got.push(`${topic}=${payload}`));
    client.subscribe("home/+/state");
    client.subscribe("apps/#");
    for (const topic of ["home/plants/state", "home/plants/state/more", "home/state", "apps/one/two", "other"]) broker.send(topic, topic.length);
    expect(got).toEqual(["home/plants/state=17", "apps/one/two=12"]);
    expect([client.options.clientId, broker.log.length]).toEqual(["a", 5]);
  });

  it("keeps a retained message for who subscribes later, and reads it back parsed", () => {
    const broker = new FakeBroker(), got: [string, boolean][] = [];
    const first = broker.mqtt.connect("mqtt://127.0.0.1", {});
    first.publish("home/state", JSON.stringify({ type: "state", source: "home", version: 1, data: { on: true } }), { retain: true });
    first.publish("home/event", "{}", {});
    const late = broker.mqtt.connect("mqtt://127.0.0.1", {});
    late.on("message", (topic: string, _payload: Buffer, packet: { retain: boolean }) => got.push([topic, packet.retain]));
    late.subscribe("home/#");
    expect(got).toEqual([["home/state", true]]);
    expect(broker.state("home/state")?.data).toEqual({ on: true });
    expect(broker.state("home/event")).toBeUndefined();
  });

  it("matches a filter as MQTT says: # takes the level above too, + takes one level and not none", () => {
    const broker = new FakeBroker();
    const heard = (filter: string, topic: string) => {
      const got: boolean[] = [];
      const client = broker.mqtt.connect("mqtt://127.0.0.1", {});
      client.on("message", (_t: string, _p: Buffer, packet: { retain: boolean }) => got.push(packet.retain));
      client.subscribe(filter);
      broker.send(topic, 1);
      client.end();
      return got;
    };
    // A live publication is not a retained one, whatever its publisher asked.
    expect(heard("apps/#", "apps")).toEqual([false]);
    expect(heard("home/+", "home/a")).toEqual([false]);
    for (const [filter, topic] of [["home/+", "home"], ["home", "home/a"], ["home/+/state", "home/state"], ["home/a", "home/b"]]) expect([filter, topic, heard(filter!, topic!)]).toEqual([filter, topic, []]);
  });

  it("forgets a retained message cleared by an empty one, and a filter a client took back", () => {
    const broker = new FakeBroker(), got: string[] = [];
    const client = broker.mqtt.connect("mqtt://127.0.0.1", {});
    client.publish("home/state", '{"data":{}}', { retain: true });
    client.publish("home/state", "", { retain: true });
    expect([broker.state("home/state"), broker.retained.size]).toEqual([undefined, 0]);
    client.on("message", (topic: string) => got.push(topic));
    client.subscribe("home/#");
    expect(got).toEqual([]);
    broker.send("home/a", 1);
    client.unsubscribe("home/#");
    broker.send("home/b", 2);
    expect(got).toEqual(["home/a"]);
  });

  it("plays a broker that is off, and a client that left", () => {
    const broker = new FakeBroker(), errors: (string | undefined)[] = [];
    const client = broker.mqtt.connect("mqtt://127.0.0.1", {});
    broker.down = true;
    client.publish("a", "1", {}, (e) => errors.push(e?.message));
    broker.down = false;
    client.publish("a", "2", {}, (e) => errors.push(e?.message));
    expect([errors, broker.log.map((l) => l.payload)]).toEqual([["broker down", undefined], ["2"]]);
    // Whoever closes the bus waits for this callback: an end that never called it would hang them.
    let ended = false;
    client.end(false, {}, () => { ended = true; });
    expect([ended, client.connected, broker.clients.size]).toEqual([true, false, 0]);
  });
});
