import type { Bot } from "../../shared/bots.ts";
import { observeVisibleAnimation } from "../lib/visibleAnimation.ts";
import { BOT_EYE_COLOR, botSprite, type SpriteMotion } from "./sprites.ts";

function spriteAnimation(element: Element, motion: SpriteMotion, duration: number) {
  return new Animation(
    new KeyframeEffect(
      element,
      motion.map(({ offset, x, y, angle, scaleX, scaleY }) => ({
        offset,
        transform: `translate(${x}%,${y}%) rotate(${angle}deg) scale(${scaleX},${scaleY})`,
        easing: "cubic-bezier(.42,0,.32,1)",
      })),
      { duration, iterations: Infinity },
    ),
  );
}

/** One bot's sprite. It animates only while `working`, on screen, and motion isn't reduced. */
export function Sprite({
  bot,
  working = false,
  className = "size-8",
}: {
  bot: Pick<Bot, "id" | "avatar">;
  working?: boolean;
  className?: string;
}) {
  const sprite = botSprite(bot);
  const animate = (node: HTMLSpanElement | null) => {
    if (!node) return;
    const [shape, eyes] = node.querySelectorAll("svg");
    if (!shape || !eyes) return;
    const body = spriteAnimation(
      sprite.keepFaceUpright ? shape : node,
      sprite.motion,
      sprite.duration,
    );
    const gaze = spriteAnimation(eyes, sprite.gaze, sprite.duration);
    return observeVisibleAnimation(node, (visible) => {
      if (visible) {
        body.play();
        gaze.play();
      } else {
        body.cancel();
        gaze.cancel();
      }
    });
  };
  return (
    <span
      aria-hidden
      data-bot-sprite={sprite.name}
      ref={working ? animate : undefined}
      className={`relative block shrink-0 ${className}`}
    >
      <svg viewBox="0 0 100 100" className="block size-full">
        <path d={sprite.path} fill={sprite.color} transform={`rotate(${sprite.rotation} 50 50)`} />
      </svg>
      <svg
        viewBox="0 0 100 100"
        className="absolute inset-0 size-full"
        style={{ transformOrigin: sprite.eyeOrigin }}
      >
        <g transform={sprite.eyes} fill={BOT_EYE_COLOR}>
          <rect x="-15" y="-11" width="11" height="22" rx="5.5" />
          <rect x="4" y="-11" width="11" height="22" rx="5.5" />
        </g>
      </svg>
    </span>
  );
}

/** A bot's avatar; a group chat shows its first two members overlapping, the lead animating. */
export function BotAvatar({
  bot,
  members,
  working = false,
  className = "size-8",
}: {
  bot: Bot;
  members?: readonly Bot[];
  working?: boolean;
  className?: string;
}) {
  if (!members || members.length < 2) {
    return <Sprite bot={bot} working={working} className={className} />;
  }
  return (
    <span aria-hidden className={`relative block shrink-0 ${className}`}>
      {members.slice(0, 2).map((member, index) => (
        <Sprite
          key={member.id}
          bot={member}
          working={working && index === 0}
          className={`absolute size-[62.5%] ${index === 0 ? "top-0 left-0" : "right-0 bottom-0"}`}
        />
      ))}
    </span>
  );
}
