// 后台：每 5 秒告诉界面时间变了，界面自己来取。
export function activate(t3x) {
  t3x.handle("now", () => ({ time: new Date().toISOString() }));
  const timer = setInterval(() => t3x.emit("tick"), 5000);
  return () => clearInterval(timer);
}
