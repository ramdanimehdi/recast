export function Logo(): React.JSX.Element {
  return (
    <div className="flex items-center gap-2" dir="ltr">
      <span className="relative grid size-7 place-items-center rounded-lg bg-ember-500">
        <span className="size-2.5 rounded-full bg-white" />
        <span className="absolute -inset-[3px] rounded-[10px] border border-ember-500/40" />
      </span>
      <span className="text-lg font-extrabold tracking-tight text-white">Recast</span>
    </div>
  )
}
