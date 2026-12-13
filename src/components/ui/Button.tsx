import * as React from 'react'
import { clsx } from 'clsx'

type NativeButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>

export type InkButtonVariant = 'primary' | 'secondary' | 'text' | 'danger' | 'danger-solid' | 'icon'
export type InkButtonSize = 'sm' | 'md' | 'lg'

export type ButtonProps = NativeButtonProps & { size?: InkButtonSize } & (
  | { variant: Exclude<InkButtonVariant, 'icon'> }
  | { variant: 'icon'; 'aria-label': string }
)

function inkClasses(variant: InkButtonVariant, size: InkButtonSize, className: string | undefined) {
  return clsx('pi-btn', `pi-btn--${variant}`, size !== 'md' && `pi-btn--${size}`, className)
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>((props, ref) => {
  const { className, variant, size = 'md', type = 'button', ...rest } = props
  return <button ref={ref} type={type} className={inkClasses(variant, size, className)} {...rest} />
})
Button.displayName = 'Button'

export { Button }
