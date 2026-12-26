import { initials } from '../lib/live'

/** A person beside their name: the picture from Google, or initials. Grey, because colours are only for live editing. `open` is someone who was invited and has not joined. */
export function Face({ name, image, open }: { name: string; image?: string | null; open?: boolean }) {
  return (
    <span className="face" data-open={open || undefined} aria-hidden="true">
      {initials(name)}{image && <img src={image} alt="" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.hidden = true }} />}
    </span>
  )
}
