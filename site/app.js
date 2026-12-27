(function(){
  var toggle=document.getElementById('nav-toggle');
  var nav=document.getElementById('side-nav');
  if(toggle&&nav){toggle.addEventListener('click',function(){
    var open=nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded',open?'true':'false');
  });}
  var here=location.pathname.split('/').pop()||'index.html';
  document.querySelectorAll('nav.side a').forEach(function(a){
    if(a.getAttribute('href')===here){a.classList.add('active');a.setAttribute('aria-current','page');}
  });
})();
