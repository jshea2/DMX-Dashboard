import React from 'react';
import { useDashboardController } from './dashboard/useDashboardController';
import ClassicDashboard from './dashboard/ClassicDashboard';
import GradientDashboard from './dashboard/gradient/GradientDashboard';
import { useTheme } from '../theme/ThemeContext';

// Both interfaces are drawn from the same controller, so they send exactly the same things.
const Dashboard = () => {
  const controller = useDashboardController();
  const { theme } = useTheme();
  return theme === 'gradient'
    ? <GradientDashboard controller={controller} />
    : <ClassicDashboard controller={controller} />;
};

export default Dashboard;
