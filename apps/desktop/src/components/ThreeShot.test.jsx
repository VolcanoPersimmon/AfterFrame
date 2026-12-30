import { expect, it, vi } from "vitest";
import { elementsOf, hookHost } from "../testing/hookHost";
import api from "../api";
import ThreeShot from "./ThreeShot";

const effects = vi.hoisted(() => []);
vi.mock("react", async (original) => ({
  ...(await original()), ...(await import("../testing/hookHost")).hooks,
  useEffect: (effect) => effects.push(effect),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key) => key }) }));
vi.mock("../api", () => ({ default: { inspectThreeShot: vi.fn(), saveThreeShot: vi.fn(), getMediaServerPort: () => 1234 } }));

it("preset ranges, a later In, reordering, and retry after a missing original preserve the edit", async () => {
  const items = ["a", "b", "c"].map((card) => ({ image_path: "/" + card + "/same.mov" }));
  const shots = items.map(({ image_path }, i) => ({
    file: image_path, version: String(i), frames: 500, rate: { num: [25, 30, 50][i], den: 1 },
  }));
  api.inspectThreeShot.mockResolvedValue({ shots });
  const dialog = hookHost(ThreeShot, { items });
  effects.shift()();
  await Promise.resolve();
  const child = (host, name) => elementsOf(host.render()).find((el) => el.type.name === name);
  const editorNode = child(dialog, "Editor");
  const editor = hookHost(editorNode.type, editorNode.props);
  const refresh = () => editor.render(child(dialog, "Editor").props);
  expect(editor.props.shots.map((shot) => shot.end)).toEqual([100, 90, 250]);
  const monitorNode = child(editor, "Monitor");
  const monitor = hookHost(monitorNode.type, monitorNode.props);
  const fields = () => elementsOf(monitor.render()).map((el) => el.props);
  fields().find((p) => p.src).ref.current = { currentTime: 0 };
  fields().find((p) => p.type === "range").onChange({ target: { value: "181" } });
  fields().find((p) => p.children === "markIn").onClick();
  refresh();
  expect(editor.props.shots[0]).toMatchObject({ start: 181, end: 281 });
  const cards = () => elementsOf(editor.render()).filter((el) => el.props.draggable);
  const event = { preventDefault() {}, stopPropagation() {}, dataTransfer: {} };
  cards()[0].props.onDragStart(event);
  cards()[2].props.onDrop(event);
  refresh();
  expect(editor.props.shots.map((shot) => shot.file)).toEqual(["/b/same.mov", "/c/same.mov", "/a/same.mov"]);
  api.saveThreeShot.mockResolvedValueOnce({ error: "missing", file: shots[0].file }).mockResolvedValueOnce({ saved: true });
  await editor.props.onSave();
  expect(elementsOf(dialog.render()).find((el) => el.props.role === "alert").props.children[1].props.children).toBe(shots[0].file);
  refresh();
  await editor.props.onSave();
  const [first, retry] = api.saveThreeShot.mock.calls;
  expect(retry).toEqual(first);
  expect(retry[0].clips[2]).toEqual({ file: "/a/same.mov", start: 181, end: 281, version: "0" });
});
