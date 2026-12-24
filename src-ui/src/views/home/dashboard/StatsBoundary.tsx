import { Component, type ReactNode } from 'react';
import { HomeHeading } from './HomeListCard';
import { CardNotice } from './HomeStats';
import { DASHBOARD_DAYS } from './home-dashboard-model';

const AGAIN_MS = 60_000;

/**
 * Figures that cannot be drawn must not take the page with them: what waits
 * for the person stays. They are drawn again by themselves after a while.
 */
export class StatsBoundary extends Component<
  { children: ReactNode },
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
    if (!this.state.failed) return this.props.children;
    return (
      <section
        className="home-board__stats"
        aria-labelledby="home-stats-heading"
      >
        <HomeHeading
          id="home-stats-heading"
          title={`The last ${DASHBOARD_DAYS} days`}
          notice={<CardNotice text="Couldn't show the figures" />}
        />
      </section>
    );
  }
}
