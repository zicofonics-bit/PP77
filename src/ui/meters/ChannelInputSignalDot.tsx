import React, { useEffect, useState } from 'react';

export interface ChannelInputSignalDotProps {
  channelIndex: number;
  present?: boolean;
  disabled?: boolean;
  subscribeSignalLevel?: (cb: (level: number) => void) => () => void;
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
  threshold?: number;
  className?: string;
  title?: string;
  activeTitle?: string;
  idleTitle?: string;
  style?: React.CSSProperties;
  activeBackgroundColor?: string;
  idleBackgroundColor?: string;
  activeBorderColor?: string;
  idleBorderColor?: string;
  activeClassName?: string;
  idleClassName?: string;
  outerClassName?: string;
  outerActiveBorderColor?: string;
  outerIdleBorderColor?: string;
}

/**
 * Isolated leaf LED indicator for physical channel input signal detection.
 * Subscribes only to boolean threshold crossings so parent console/strip components
 * never re-render when input signal levels fluctuate.
 */
export const ChannelInputSignalDot: React.FC<ChannelInputSignalDotProps> = React.memo(({
  channelIndex,
  present = false,
  disabled = false,
  subscribeSignalLevel,
  subscribeChannelInputSignal,
  threshold = 0.008,
  className = '',
  title,
  activeTitle,
  idleTitle,
  style,
  activeBackgroundColor,
  idleBackgroundColor,
  activeBorderColor,
  idleBorderColor,
  activeClassName = '',
  idleClassName = '',
  outerClassName,
  outerActiveBorderColor,
  outerIdleBorderColor,
}) => {
  const [livePresent, setLivePresent] = useState<boolean>(present);
  const presentRef = React.useRef<boolean>(present);

  useEffect(() => {
    presentRef.current = present;
    setLivePresent((prev) => (prev === present ? prev : present));
  }, [present]);

  useEffect(() => {
    if (disabled) {
      if (presentRef.current) {
        presentRef.current = false;
        setLivePresent(false);
      }
      return;
    }
    const handleLevel = (level: number) => {
      const next = level > threshold;
      if (presentRef.current === next) return;
      presentRef.current = next;
      setLivePresent(next);
    };
    if (subscribeChannelInputSignal) {
      return subscribeChannelInputSignal(channelIndex, handleLevel);
    }
    if (subscribeSignalLevel) {
      return subscribeSignalLevel(handleLevel);
    }
    return;
  }, [subscribeChannelInputSignal, subscribeSignalLevel, channelIndex, disabled, threshold]);

  const effectivePresent = !disabled && livePresent;
  const resolvedTitle = title ?? (effectivePresent ? activeTitle : idleTitle);

  if (outerClassName) {
    return (
      <span
        style={{
          borderColor: effectivePresent ? outerActiveBorderColor : outerIdleBorderColor,
        }}
        className={outerClassName}
      >
        <span
          title={resolvedTitle}
          style={{
            ...style,
            backgroundColor: effectivePresent ? activeBackgroundColor : idleBackgroundColor,
          }}
          className={`${className} ${effectivePresent ? activeClassName : idleClassName}`.trim()}
        />
      </span>
    );
  }

  return (
    <span
      title={resolvedTitle}
      style={{
        ...style,
        ...(activeBackgroundColor !== undefined || idleBackgroundColor !== undefined
          ? { backgroundColor: effectivePresent ? activeBackgroundColor : idleBackgroundColor }
          : {}),
        ...(activeBorderColor !== undefined || idleBorderColor !== undefined
          ? { borderColor: effectivePresent ? activeBorderColor : idleBorderColor }
          : {}),
      }}
      className={`${className} ${effectivePresent ? activeClassName : idleClassName}`.trim()}
    />
  );
});
