// Drawing a block again costs more than anything else in a frame, and most frames only move a spinner.
// A session's state is replaced, never changed in place, so what was drawn from one of its objects
// stays right for that object: it is kept with the object and goes when the object does.

interface Drawn<T> {
	key: string;
	value: T;
}

export class Memo<O extends object, T> {
	private readonly drawn = new WeakMap<O, Drawn<T>>();

	/** What `draw` gave for `owner` and `key` (the width and anything else it depends on); drawn again when either differs. */
	get(owner: O, key: string, draw: () => T): T {
		const last = this.drawn.get(owner);
		if (last?.key === key) return last.value;
		const value = draw();
		this.drawn.set(owner, { key, value });
		return value;
	}
}
