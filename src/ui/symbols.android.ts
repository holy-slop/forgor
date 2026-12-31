import type { ImageSourcePropType } from 'react-native';

import accountCircle from '@expo/material-symbols/account_circle.xml';
import add from '@expo/material-symbols/add.xml';
import archive from '@expo/material-symbols/archive.xml';
import arrowBack from '@expo/material-symbols/arrow_back.xml';
import arrowCircleRight from '@expo/material-symbols/arrow_circle_right.xml';
import calendarClock from '@expo/material-symbols/calendar_clock.xml';
import calendarMonth from '@expo/material-symbols/calendar_month.xml';
import chatBubble from '@expo/material-symbols/chat_bubble.xml';
import check from '@expo/material-symbols/check.xml';
import checkCircle from '@expo/material-symbols/check_circle.xml';
import checklist from '@expo/material-symbols/checklist.xml';
import chevronRight from '@expo/material-symbols/chevron_right.xml';
import close from '@expo/material-symbols/close.xml';
import contentCopy from '@expo/material-symbols/content_copy.xml';
import trashCan from '@expo/material-symbols/delete.xml';
import driveFileMove from '@expo/material-symbols/drive_file_move.xml';
import eventAvailable from '@expo/material-symbols/event_available.xml';
import filterList from '@expo/material-symbols/filter_list.xml';
import folder from '@expo/material-symbols/folder.xml';
import formatIndentDecrease from '@expo/material-symbols/format_indent_decrease.xml';
import formatIndentIncrease from '@expo/material-symbols/format_indent_increase.xml';
import formatListBulleted from '@expo/material-symbols/format_list_bulleted.xml';
import info from '@expo/material-symbols/info.xml';
import keyboardArrowDown from '@expo/material-symbols/keyboard_arrow_down.xml';
import keyboardArrowUp from '@expo/material-symbols/keyboard_arrow_up.xml';
import libraryAdd from '@expo/material-symbols/library_add.xml';
import mobile from '@expo/material-symbols/mobile.xml';
import moreVert from '@expo/material-symbols/more_vert.xml';
import palette from '@expo/material-symbols/palette.xml';
import pedalBike from '@expo/material-symbols/pedal_bike.xml';
import personAlert from '@expo/material-symbols/person_alert.xml';
import radioButtonChecked from '@expo/material-symbols/radio_button_checked.xml';
import radioButtonUnchecked from '@expo/material-symbols/radio_button_unchecked.xml';
import refresh from '@expo/material-symbols/refresh.xml';
import remove from '@expo/material-symbols/remove.xml';
import repeat from '@expo/material-symbols/repeat.xml';
import schedule from '@expo/material-symbols/schedule.xml';
import search from '@expo/material-symbols/search.xml';
import settings from '@expo/material-symbols/settings.xml';
import swapVert from '@expo/material-symbols/swap_vert.xml';
import tag from '@expo/material-symbols/tag.xml';
import unfoldMore from '@expo/material-symbols/unfold_more.xml';
import viewColumn from '@expo/material-symbols/view_column.xml';
import viewKanban from '@expo/material-symbols/view_kanban.xml';
import visibilityOff from '@expo/material-symbols/visibility_off.xml';
import wandStars from '@expo/material-symbols/wand_stars.xml';
import warning from '@expo/material-symbols/warning.xml';
import wifi from '@expo/material-symbols/wifi.xml';
import wifiOff from '@expo/material-symbols/wifi_off.xml';

import addCircleFill from '../../assets/symbols/add_circle_fill.xml';
import apartmentFill from '../../assets/symbols/apartment_fill.xml';
import arrowCircleUpFill from '../../assets/symbols/arrow_circle_up_fill.xml';
import backpackFill from '../../assets/symbols/backpack_fill.xml';
import bookmarkFill from '../../assets/symbols/bookmark_fill.xml';
import buildFill from '../../assets/symbols/build_fill.xml';
import cakeFill from '../../assets/symbols/cake_fill.xml';
import cancelFill from '../../assets/symbols/cancel_fill.xml';
import checkCircleFill from '../../assets/symbols/check_circle_fill.xml';
import circleFill from '../../assets/symbols/circle_fill.xml';
import cloudFill from '../../assets/symbols/cloud_fill.xml';
import descriptionFill from '../../assets/symbols/description_fill.xml';
import directionsCarFill from '../../assets/symbols/directions_car_fill.xml';
import directionsWalkFill from '../../assets/symbols/directions_walk_fill.xml';
import ecoFill from '../../assets/symbols/eco_fill.xml';
import editFill from '../../assets/symbols/edit_fill.xml';
import favoriteFill from '../../assets/symbols/favorite_fill.xml';
import flightFill from '../../assets/symbols/flight_fill.xml';
import folderFill from '../../assets/symbols/folder_fill.xml';
import hardwareFill from '../../assets/symbols/hardware_fill.xml';
import homeFill from '../../assets/symbols/home_fill.xml';
import inboxFill from '../../assets/symbols/inbox_fill.xml';
import localCafeFill from '../../assets/symbols/local_cafe_fill.xml';
import locationOnFill from '../../assets/symbols/location_on_fill.xml';
import menuBookFill from '../../assets/symbols/menu_book_fill.xml';
import musicNoteFill from '../../assets/symbols/music_note_fill.xml';
import petsFill from '../../assets/symbols/pets_fill.xml';
import redeemFill from '../../assets/symbols/redeem_fill.xml';
import restaurantFill from '../../assets/symbols/restaurant_fill.xml';
import schoolFill from '../../assets/symbols/school_fill.xml';
import sellFill from '../../assets/symbols/sell_fill.xml';
import shoppingBasketFill from '../../assets/symbols/shopping_basket_fill.xml';
import shoppingCartFill from '../../assets/symbols/shopping_cart_fill.xml';
import sportsEsportsFill from '../../assets/symbols/sports_esports_fill.xml';
import starFill from '../../assets/symbols/star_fill.xml';
import viewKanbanFill from '../../assets/symbols/view_kanban_fill.xml';
import wbTwilightFill from '../../assets/symbols/wb_twilight_fill.xml';
import weekendFill from '../../assets/symbols/weekend_fill.xml';
import wineBarFill from '../../assets/symbols/wine_bar_fill.xml';
import workFill from '../../assets/symbols/work_fill.xml';

/**
 * The Material Symbol that stands for each SF Symbol, whose names lists and the shared code use. Outlined
 * ones come from `@expo/material-symbols`; it has no filled ones, so those are in `assets/symbols/`, made with
 * `npx add-material-symbols --fill -o assets/symbols <name>`.
 */
const SYMBOLS = new Map<string, ImageSourcePropType>(Object.entries({
  'list.bullet': formatListBulleted,
  'bookmark.fill': bookmarkFill,
  mappin: locationOnFill,
  'gift.fill': redeemFill,
  'birthday.cake.fill': cakeFill,
  'graduationcap.fill': schoolFill,
  'backpack.fill': backpackFill,
  pencil: editFill,
  'doc.fill': descriptionFill,
  'book.fill': menuBookFill,
  'cart.fill': shoppingCartFill,
  'basket.fill': shoppingBasketFill,
  'fork.knife': restaurantFill,
  'cup.and.saucer.fill': localCafeFill,
  'wineglass.fill': wineBarFill,
  'house.fill': homeFill,
  'building.2.fill': apartmentFill,
  'briefcase.fill': workFill,
  'hammer.fill': hardwareFill,
  'wrench.fill': buildFill,
  airplane: flightFill,
  'car.fill': directionsCarFill,
  bicycle: pedalBike,
  'figure.walk': directionsWalkFill,
  'heart.fill': favoriteFill,
  'pawprint.fill': petsFill,
  'leaf.fill': ecoFill,
  'music.note': musicNoteFill,
  'gamecontroller.fill': sportsEsportsFill,
  'star.fill': starFill,
  archivebox: archive,
  'arrow.clockwise': refresh,
  'arrow.right.circle': arrowCircleRight,
  'arrow.right.square': driveFileMove,
  'arrow.up.arrow.down': swapVert,
  'arrow.up.circle.fill': arrowCircleUpFill,
  'bubble.left': chatBubble,
  calendar: calendarMonth,
  'calendar.badge.checkmark': eventAvailable,
  'calendar.badge.clock': calendarClock,
  checklist: checklist,
  checkmark: check,
  'checkmark.circle': checkCircle,
  'checkmark.circle.fill': checkCircleFill,
  'chevron.down': keyboardArrowDown,
  'chevron.left': arrowBack,
  'chevron.right': chevronRight,
  'chevron.up': keyboardArrowUp,
  'chevron.up.chevron.down': unfoldMore,
  circle: radioButtonUnchecked,
  'circle.fill': circleFill,
  clock: schedule,
  'decrease.indent': formatIndentDecrease,
  'doc.on.doc': contentCopy,
  ellipsis: moreVert,
  'exclamationmark.triangle': warning,
  'eye.slash': visibilityOff,
  folder: folder,
  'folder.fill': folderFill,
  gearshape: settings,
  'icloud.fill': cloudFill,
  'increase.indent': formatIndentIncrease,
  'info.circle': info,
  iphone: mobile,
  'largecircle.fill.circle': radioButtonChecked,
  'line.3.horizontal.decrease.circle': filterList,
  magnifyingglass: search,
  number: tag,
  minus: remove,
  paintpalette: palette,
  'person.crop.circle': accountCircle,
  'person.crop.circle.badge.exclamationmark': personAlert,
  plus: add,
  'plus.circle.fill': addCircleFill,
  'rectangle.stack': viewKanban,
  'rectangle.stack.badge.plus': libraryAdd,
  'rectangle.stack.fill': viewKanbanFill,
  'rectangle.split.3x1': viewColumn,
  repeat: repeat,
  'sofa.fill': weekendFill,
  'sunrise.fill': wbTwilightFill,
  'tag.fill': sellFill,
  trash: trashCan,
  'tray.fill': inboxFill,
  'wand.and.stars': wandStars,
  wifi: wifi,
  'wifi.slash': wifiOff,
  xmark: close,
  'xmark.circle.fill': cancelFill,
}));

/** The icon for an SF Symbol's name, for `Icon`'s `source`. A name without one gets the plain list's. */
export function symbol(sfName: string | undefined): ImageSourcePropType {
  return SYMBOLS.get(sfName ?? '') ?? formatListBulleted;
}
