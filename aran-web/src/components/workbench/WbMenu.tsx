import { Menu, type MenuClasses, type MenuProps } from '../ui/Menu';

/**
 * The workbench's Run ▾, ⋯ and export menus: the shared `Menu` (UI audit C4, J8-F20 — one
 * component per pattern) in the workbench's own skin. Its keyboard contract is `Menu`'s.
 */

const WB_MENU_CLASSES: MenuClasses = {
  wrap: 'wb-menu-wrap',
  menu: 'wb-menu',
  menuLeft: 'is-left',
  item: 'wb-menu-item',
  itemDanger: 'is-danger',
  label: 'wb-menu-label',
  hint: 'wb-menu-hint',
  reason: 'wb-menu-reason',
  trigger: 'btn btn-ghost sm',
};

export function WbMenu(props: Omit<MenuProps, 'classes'>) {
  return <Menu {...props} classes={WB_MENU_CLASSES} />;
}
