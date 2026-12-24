import { Component, type ReactNode } from 'react';
import { HomeHeading } from './HomeListCard';
import { CardNotice } from './HomeStats';

const AGAIN_MS = 60_000;

/**
 * A part of Home that cannot be drawn says so in its own place and leaves the
 * other parts standing. It is drawn again by itself after a while.
 */
export class PartBoundary extends Component<
  { name: string; title: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  private timer?: ReturnType<typeof setTimeout>;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.setState({ failed: false }), AGAIN_MS);
  }

  componentWillUnmount() {
    clearTimeout(this.timer);
  }

  render() {
    const { name, title, children } = this.props;
    if (!this.state.failed) return children;
    const id = `home-${name}-failed-heading`;
    return (
      <section className={`home-board__${name}`} aria-labelledby={id}>
        <HomeHeading
          id={id}
          title={title}
          notice={<CardNotice text="Couldn't show this" />}
        />
      </section>
    );
  }
}
